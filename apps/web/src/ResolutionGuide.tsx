import { useId, type ReactNode } from 'react';
import { ArrowRight, CheckCircle2, CircleHelp } from 'lucide-react';
import './resolution-guide.css';

/** Guidance projects current state; the owning form retains every command and guard. */
export function ResolutionGuide({ title, description, children, footer, tone = 'attention', label = 'Next step', className = '' }: {
  title: string;
  description: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  tone?: 'attention' | 'neutral' | 'success';
  label?: string;
  className?: string;
}) {
  const descriptionId = useId();
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'neutral' ? CircleHelp : ArrowRight;
  return <section className={`resolution-guide resolution-guide-${tone} ${className}`} aria-label={label} aria-describedby={descriptionId}>
    <div className="resolution-heading"><Icon size={19} aria-hidden="true" /><h3>{title}</h3></div>
    <div className="resolution-description" id={descriptionId}>{description}</div>
    {children}
    {footer ? <div className="resolution-footer">{footer}</div> : null}
  </section>;
}
