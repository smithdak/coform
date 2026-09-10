import { memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const plugins = [remarkGfm];
/** The original text remains in the trace. HTML and remote image loads are omitted. */
export const AgentMessage = memo(function AgentMessage({ text }: { text: string }) {
  return <div className="agent-message-markdown"><Markdown remarkPlugins={plugins} skipHtml components={{
    a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
    img: ({ alt }) => <span className="field-help">{alt ? `Image: ${alt}` : 'Image reference'}</span>,
  }}>{text}</Markdown></div>;
});
