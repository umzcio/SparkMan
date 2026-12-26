import type { PlanOfLogin } from './protocol'

/** Antigravity counts Gemini and the other models apart: the row that a model is in. */
export const limitsOf = (plans: PlanOfLogin[], model: string | null | undefined): PlanOfLogin | undefined => plans.find((p) => /gemini/i.test(p.profile) === (!model || model.startsWith('gemini'))) ?? plans[0]
