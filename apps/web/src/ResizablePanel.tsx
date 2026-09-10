import { forwardRef, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type HTMLAttributes, type PointerEvent } from 'react';
import './resizable-panel.css';

export const DEFAULT_PANEL_WIDTH = 480;
const MIN_PANEL_WIDTH = 360;
const MAX_PANEL_WIDTH = 720;
const MIN_MAIN_WIDTH = 400;
const WIDTH_STORAGE_KEY = 'coform.ui.right-panel-width';

function normalizedWidth(value: number): number {
  return Number.isFinite(value) ? Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, Math.round(value))) : DEFAULT_PANEL_WIDTH;
}
function storedWidth(value: string | null): number {
  if (!value) return DEFAULT_PANEL_WIDTH;
  try { const parsed: unknown = JSON.parse(value); return typeof parsed === 'number' ? normalizedWidth(parsed) : DEFAULT_PANEL_WIDTH; }
  catch { return DEFAULT_PANEL_WIDTH; }
}
let preference: number | undefined;
let observedStorageValue: string | null | undefined;
const preferenceListeners = new Set<() => void>();
function readStoredPreference() {
  try {
    const value = window.localStorage.getItem(WIDTH_STORAGE_KEY);
    // A failed write keeps its useful in-memory preference. Only a changed
    // persisted value replaces it when subscribers return.
    if (preference === undefined || (observedStorageValue !== undefined && value !== observedStorageValue)) preference = storedWidth(value);
    observedStorageValue = value;
  } catch { /* Existing memory remains usable when storage reads are denied. */ }
  preference ??= DEFAULT_PANEL_WIDTH;
}
function preferenceSnapshot(): number {
  if (preference === undefined) readStoredPreference();
  return preference ?? DEFAULT_PANEL_WIDTH;
}
function publishPreference(value: number) {
  preference = value;
  for (const listener of preferenceListeners) listener();
}
function onStorage(event: StorageEvent) {
  if (event.key === WIDTH_STORAGE_KEY || event.key === null) {
    observedStorageValue = event.newValue;
    publishPreference(storedWidth(event.newValue));
  }
}
function subscribePreference(listener: () => void) {
  const first = !preferenceListeners.size;
  preferenceListeners.add(listener);
  if (first && typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    const previous = preference;
    readStoredPreference();
    if (preference !== previous) for (const subscriber of preferenceListeners) subscriber();
  }
  return () => {
    preferenceListeners.delete(listener);
    if (!preferenceListeners.size && typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}
function setPreferredWidth(value: number) {
  const next = normalizedWidth(value);
  try {
    const value = JSON.stringify(next);
    window.localStorage.setItem(WIDTH_STORAGE_KEY, value);
    observedStorageValue = value;
  } catch { /* Memory preference still works when storage is unavailable. */ }
  publishPreference(next);
}
function resetPreferredWidth() { setPreferredWidth(DEFAULT_PANEL_WIDTH); }

/** A device preference only. No workspace identity, content, or authority is stored. */
export function usePanelWidthPreference() {
  const preferredWidth = useSyncExternalStore(subscribePreference, preferenceSnapshot, () => DEFAULT_PANEL_WIDTH);
  return { preferredWidth, setPreferredWidth, resetPreferredWidth };
}

/** Keep a readable main surface; preserve the user's preference across temporary clamps. */
export function panelGeometry(availableWidth: number, preferredWidth: number, viewportWidth: number) {
  const available = Math.max(0, Math.floor(Number.isFinite(availableWidth) ? availableWidth : 0));
  if (viewportWidth <= 760) return { layout: 'mobile' as const, width: available, min: available, max: available };
  if (available < MIN_PANEL_WIDTH + MIN_MAIN_WIDTH) return { layout: 'stacked' as const, width: available, min: available, max: available };
  const max = Math.min(MAX_PANEL_WIDTH, available - MIN_MAIN_WIDTH);
  return { layout: 'split' as const, width: Math.min(max, normalizedWidth(preferredWidth)), min: MIN_PANEL_WIDTH, max };
}

type Props = HTMLAttributes<HTMLElement>;
type Drag = { pointerId: number; startX: number; startWidth: number; width: number };

/** Drop-in aside with a desktop splitter. Existing mobile dialog semantics stay on the aside. */
export const ResizablePanel = forwardRef<HTMLElement, Props>(function ResizablePanel({ children, className = '', style, id, ...attributes }, forwardedRef) {
  const generatedId = useId();
  const panelId = id ?? `right-panel-${generatedId}`;
  const frame = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const { preferredWidth } = usePanelWidthPreference();
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [size, setSize] = useState(() => ({ available: 0, viewport: typeof window === 'undefined' ? 1280 : window.innerWidth }));
  const geometry = panelGeometry(size.available, dragWidth ?? preferredWidth, size.viewport);

  useLayoutEffect(() => {
    const container = frame.current?.parentElement;
    if (!container) return;
    const measure = () => {
      const next = { available: container.clientWidth, viewport: window.innerWidth };
      setSize(current => current.available === next.available && current.viewport === next.viewport ? current : next);
    };
    measure();
    const observer = new ResizeObserver(measure); observer.observe(container);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  useLayoutEffect(() => {
    if (geometry.layout === 'split' || !drag.current) return;
    const pointerId = drag.current.pointerId; drag.current = null; setDragWidth(null);
    if (handle.current?.hasPointerCapture(pointerId)) handle.current.releasePointerCapture(pointerId);
  }, [geometry.layout]);

  const clamp = (width: number) => Math.max(geometry.min, Math.min(geometry.max, Math.round(width)));
  function finishDrag(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (commit) setPreferredWidth(clamp(current.width));
    setDragWidth(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return <div ref={frame} className="resizable-panel-frame" data-panel-layout={geometry.layout} data-resizing={dragWidth !== null || undefined} style={{ '--right-panel-width': `${geometry.width}px` } as CSSProperties}>
    {geometry.layout === 'split' ? <div ref={handle} className="panel-resize-handle" role="separator" tabIndex={0} aria-label={`Resize ${attributes['aria-label'] ?? 'right panel'}`} aria-orientation="vertical" aria-controls={panelId} aria-valuemin={geometry.min} aria-valuemax={geometry.max} aria-valuenow={geometry.width} aria-valuetext={`${geometry.width} pixels wide`} aria-description="Left Arrow widens the panel; Right Arrow narrows it. Home selects the minimum width and End the maximum. Double-click resets the width." title="Drag to resize · double-click to reset"
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: geometry.width, width: geometry.width };
        setDragWidth(geometry.width);
      }}
      onPointerMove={event => {
        const current = drag.current; if (!current || current.pointerId !== event.pointerId) return;
        current.width = clamp(current.startWidth + current.startX - event.clientX); setDragWidth(current.width);
      }}
      onPointerUp={event => finishDrag(event, true)} onPointerCancel={event => finishDrag(event, false)} onLostPointerCapture={event => finishDrag(event, false)}
      onDoubleClick={() => { drag.current = null; setDragWidth(null); resetPreferredWidth(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const step = event.shiftKey ? 48 : 16;
        const next = event.key === 'ArrowLeft' ? geometry.width + step : event.key === 'ArrowRight' ? geometry.width - step : event.key === 'Home' ? geometry.min : event.key === 'End' ? geometry.max : undefined;
        if (next === undefined) return;
        event.preventDefault(); event.stopPropagation(); setPreferredWidth(clamp(next));
      }}><span aria-hidden="true" /></div> : null}
    <aside {...attributes} ref={forwardedRef} id={panelId} className={`resizable-panel ${className}`} style={style}>{children}</aside>
  </div>;
});
