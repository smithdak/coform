import { Brain, Cpu, ShieldCheck } from 'lucide-react';
import { harnessControlError, type HarnessConnection } from '@coform/contracts';

export interface SessionControls { model: string; reasoningEffort: string; approvalPolicy: string }

export function sessionControlsAvailable(connection: HarnessConnection | undefined, controls: SessionControls) {
  if (!connection) return false;
  return !harnessControlError(connection, controls);
}

export function SessionRunControls({ connection, value, disabled, onChange }: { connection?: HarnessConnection | undefined; value: SessionControls; disabled: boolean; onChange: (value: SessionControls) => void }) {
  const model = value.model === 'default' ? connection?.models.find(item => item.isDefault) : connection?.models.find(item => item.id === value.model);
  const efforts = model?.reasoningEfforts ?? [];
  const policies = connection?.approvalPolicies ?? [];
  const policy = policies.find(item => item.id === (value.approvalPolicy === 'default' ? connection?.defaultApprovalPolicy : value.approvalPolicy));
  return <>
    <div className="session-run-controls">
      <label><Cpu size={15} /><span className="sr-only">Model</span><select aria-label="Model" value={value.model} disabled={disabled || !connection} onChange={event => onChange({ ...value, model: event.target.value, reasoningEffort: 'default' })}>
        <option value="default">{connection?.models.find(item => item.isDefault)?.name ? `${connection.models.find(item => item.isDefault)!.name} · default` : 'Default model'}</option>
        {value.model !== 'default' && !connection?.models.some(item => item.id === value.model) ? <option value={value.model} disabled>{value.model} · unavailable</option> : null}
        {connection?.models.filter(item => item.id !== 'default').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label><Brain size={15} /><span className="sr-only">Reasoning effort</span><select aria-label="Reasoning effort" value={value.reasoningEffort} disabled={disabled || !efforts.length} onChange={event => onChange({ ...value, reasoningEffort: event.target.value })}>
        <option value="default">{efforts.length ? 'Default reasoning' : 'Reasoning · provider default'}</option>
        {value.reasoningEffort !== 'default' && !efforts.some(item => item.id === value.reasoningEffort) ? <option value={value.reasoningEffort} disabled>{value.reasoningEffort} · unavailable</option> : null}
        {efforts.filter(item => item.id !== 'default').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label><ShieldCheck size={15} /><span className="sr-only">Approval permissions</span><select aria-label="Approval permissions" value={value.approvalPolicy} disabled={disabled || !policies.length} onChange={event => onChange({ ...value, approvalPolicy: event.target.value })}>
        <option value="default">{policies.find(item => item.id === connection?.defaultApprovalPolicy)?.name ? `${policies.find(item => item.id === connection?.defaultApprovalPolicy)!.name} · default` : 'Provider approvals'}</option>
        {value.approvalPolicy !== 'default' && !policies.some(item => item.id === value.approvalPolicy) ? <option value={value.approvalPolicy} disabled>{value.approvalPolicy} · unavailable</option> : null}
        {policies.filter(item => item.id !== 'default').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
    </div>
    {connection?.modelCatalogStatus === 'unavailable' ? <p className="field-help">{connection.modelCatalogMessage ?? 'The model list is unavailable. The provider default remains available.'}</p> : null}
    {policy?.description ? <p className="session-permission-description">{policy.description}</p> : null}
  </>;
}
