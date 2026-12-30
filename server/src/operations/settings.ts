import { writeAudit } from '../audit';
import { failure } from '../errors';
import { getSettings, updateSettings } from '../settings';
import { nowIso, requirePerm, type OpHandler } from './helpers';

export const settingsUpdate: OpHandler = async (ctx) => {
  requirePerm(ctx, 'settings.manage');
  const values = ctx.op.payload.values as Record<string, unknown>;
  const before = await getSettings(ctx.q);
  const merged = { ...before, ...values } as typeof before;
  if (!merged.payment_methods.cash && !merged.payment_methods.mobile_money && !merged.payment_methods.bank) {
    throw failure('INVALID_SETTINGS', 'At least one payment method must stay enabled.');
  }
  if (merged.tax_enabled && (merged.tax_rate < 0 || merged.tax_rate > 100)) {
    throw failure('INVALID_SETTINGS', 'Tax rate must be between 0 and 100 percent.');
  }
  if (!merged.product_units || merged.product_units.length === 0) {
    throw failure('INVALID_SETTINGS', 'At least one product unit is required.');
  }
  const after = await updateSettings(ctx.q, values, ctx.user.id);
  const safe = (s: typeof before) => {
    const copy: Record<string, any> = { ...s };
    if (typeof copy.business_logo === 'string' && copy.business_logo.length > 200) copy.business_logo = '[image data]';
    return copy;
  };
  const changedKeys = Object.keys(values);
  await writeAudit(ctx.q, {
    user_id: ctx.user.id,
    user_name: ctx.user.name,
    action: 'settings.update',
    entity_type: 'system_settings',
    entity_id: 'settings',
    details: { changed_keys: changedKeys, before: safe(before), after: safe(after) },
    ip_address: ctx.ip ?? null,
    device_id: ctx.op.device_id
  });
  return { keys: changedKeys, updated_at: nowIso() };
};
