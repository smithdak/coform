// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SharedSessionResponse } from './NativeWorkUpdates';

describe('shared session response rendering', () => {
  it('preserves response structure without automatic remote resources or executable HTML', () => {
    const html = renderToStaticMarkup(<SharedSessionResponse body={'## Findings\n\n- Actual response text\n\n| Check | Result |\n| --- | --- |\n| Review | Needed |\n\n![Screenshot](https://remote.invalid/track?private=token)\n\n<img src="https://remote.invalid/html">\n<script>run()</script>\n<iframe src="https://remote.invalid/frame"></iframe>'} />);
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('h2')?.textContent).toBe('Findings');
    expect(document.querySelector('li')?.textContent).toBe('Actual response text');
    expect(document.querySelector('table')).not.toBeNull();
    expect(document.body.textContent).toContain('Image: Screenshot');
    expect(document.querySelector('img,script,iframe,link,source')).toBeNull();
    expect(html).not.toContain('remote.invalid');
  });
  it('keeps user-activated source links separate from the session and removes unsafe destinations', () => {
    const html = renderToStaticMarkup(<SharedSessionResponse body={'[Source](https://example.com/source)\n\n[Unsafe](javascript:alert%281%29)'} />);
    const document = new DOMParser().parseFromString(html, 'text/html');
    const links = [...document.querySelectorAll('a')];
    expect(links[0]?.getAttribute('href')).toBe('https://example.com/source');
    expect(links[0]?.getAttribute('target')).toBe('_blank');
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[1]?.getAttribute('href')).not.toContain('javascript:');
  });
});
