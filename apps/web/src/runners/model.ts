import type { Profile } from '../../../../packages/operations/onboarding.ts'
import type { Agent, Onboarding, Runner, Draft } from '../../../../packages/sdk/onboarding.ts'
export type { Agent, Onboarding, Runner, Draft, Link, GrantRequest } from '../../../../packages/sdk/onboarding.ts'
export type Step =
  | { step: 1 }
  | { step: 2; runnerId: string }
  | { step: 3; runnerId: string; profile: string; fingerprint: string; name: string }

export function available(d: Runner) {
  return (d.owned || d.purpose === 'shared') && d.online && d.paired && !d.revoked && !d.paused && !d.report?.paused
}
export function attached(agents: Agent[], runnerId: string, profile: Profile) {
  return agents.find((a) => a.runnerId === runnerId && a.profile === profile.key)
}
export function confirmProfile(runnerId: string, p: Profile, name = p.name): Step {
  return { step: 3, runnerId, profile: p.key, fingerprint: p.fingerprint, name }
}
export function chooseRunner(d: Runner, agents: Agent[]): Step {
  const profiles = d.report?.profiles ?? []
  const remaining = profiles.filter((p) => !attached(agents, d.id, p))
  const only = remaining.length === 1 ? remaining[0] : undefined
  return available(d) && only?.status === 'ready' && profiles.filter((p) => p.engine === only.engine).length === 1
    ? confirmProfile(d.id, only)
    : { step: 2, runnerId: d.id }
}
export function firstStep(data: Onboarding, draft: Draft | null): Step {
  if (draft) {
    const d = data.devices.find((d) => d.id === draft.runnerId)
    if (!d || draft.step === 1 || !available(d)) return { step: 1 }
    const p = d.report?.profiles?.find((p) => p.key === draft.profile)
    if (
      draft.step === 3 &&
      p?.status === 'ready' &&
      p.fingerprint === draft.fingerprint &&
      !attached(data.agents, d.id, p)
    )
      return confirmProfile(d.id, p, draft.name)
    return { step: 2, runnerId: d.id }
  }
  const online = data.devices.filter(available)
  return online.length === 1 && online[0] ? chooseRunner(online[0], data.agents) : { step: 1 }
}
