import { useId } from 'react';
import type { HarnessApproval } from '@coform/contracts';

const instructions: Record<HarnessApproval['kind'], string> = {
  command: 'Review the command and its context, then decide whether the agent may run it.',
  'file-change': 'Review the proposed file change, then approve this request to allow it or deny it to decline.',
  tool: 'Review the requested tool action, then decide whether the agent may use it.',
  input: 'Answer the questions below, then send your response to the agent.',
  permissions: 'Review the requested access, then decide whether to grant this request.',
};

export function approvalInstruction(approval: HarnessApproval) {
  return approval.kind === 'input' && !approval.questions?.length
    ? 'Review the agent’s request, then send a response to accept it or deny the request to decline.'
    : instructions[approval.kind];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Read only known native fields. Unknown records remain in the exact-request disclosure. */
export function approvalContext(approval: HarnessApproval): Array<{ label: string; value: string }> {
  if (approval.kind === 'input') return [];
  const data = record(approval.data);
  const fields: Array<{ label: string; value: string }> = [];
  function add(label: string, value: unknown) {
    if (typeof value === 'string' && value.trim() && value.trim() !== approval.title.trim()) fields.push({ label, value });
  }
  if (data['method'] === 'item/commandExecution/requestApproval' && approval.kind === 'command') {
    const params = record(data['params']);
    add('Command', params['command']); add('Working directory', params['cwd']);
  } else if (data['method'] === 'item/fileChange/requestApproval' && approval.kind === 'file-change') {
    add('Requested directory access', record(data['params'])['grantRoot']);
  } else if (typeof data['tool'] === 'string') {
    const input = record(data['input']);
    add('Tool', data['tool']);
    if (data['tool'] === 'Bash' && approval.kind === 'command') add('Command', input['command']);
    if (['Edit', 'Write', 'MultiEdit'].includes(data['tool']) && approval.kind === 'file-change') add('File', input['file_path']);
  }
  return fields;
}

export function SessionApprovalFields({ approval, answers, disabled, onAnswer }: {
  approval: HarnessApproval;
  answers: Record<string, string[]>;
  disabled: boolean;
  onAnswer: (questionId: string, value: string) => void;
}) {
  const id = useId();
  const fields = approvalContext(approval);
  return <>
    {fields.length ? <dl className="session-approval-context">{fields.map(field => <div key={field.label}><dt>{field.label}</dt><dd><code>{field.value}</code></dd></div>)}</dl> : null}
    {approval.questions?.map((question, index) => {
      const value = answers[question.id]?.[0] ?? '';
      const options = [...new Set(question.options ?? [])];
      return options.length > 0 && options.length <= 6
        ? <fieldset className="session-approval-question" key={question.id} disabled={disabled}>
          <legend>{question.question}</legend>
          <div className="session-approval-choices">{options.map(option => <label key={option}>
            <input type="radio" name={`${id}-${index}`} value={option} checked={value === option} onChange={() => onAnswer(question.id, option)} />
            <span>{option}</span>
          </label>)}</div>
        </fieldset>
        : <label className="session-approval-question" key={question.id}>{question.question}
          {options.length ? <select value={value} disabled={disabled} onChange={event => onAnswer(question.id, event.target.value)}><option value="">Choose a response</option>{options.map(option => <option value={option} key={option}>{option}</option>)}</select>
            : <textarea rows={2} value={value} disabled={disabled} onChange={event => onAnswer(question.id, event.target.value)} />}
        </label>;
    })}
  </>;
}
