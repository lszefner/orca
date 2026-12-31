import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  keptProviderRelay,
  keptRunningProviderRelayPid,
  keptProviderRelaySpawnToken
} from '../../../provider-relay/app-provider-relays'
import {
  acquiredAgentSessionAccount,
  type ClaudeAccountRecipe
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import {
  agentSessionRunPlacement,
  relayedPlacementRootExited
} from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { probeAgentSessionProcessIdentity } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { getClaudeProjectAccounts } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import { protectsClaudeProject } from '../../../claude-accounts/profiles/routing/claude-project-accounts'

async function retainedProcessMatches(record: AgentSessionRecord, pid: number): Promise<boolean> {
  const { sessionId } = record
  const receipt = acquiredAgentSessionAccount(record, 'local')
  const run = agentSessionRunPlacement(record)
  const relay = keptProviderRelay(sessionId)
  const token = keptProviderRelaySpawnToken(sessionId)
  if (
    !receipt?.recipe.projectIdentity ||
    run?.kind !== 'relayed' ||
    receipt.fence < (run.launchFence ?? run.fence) ||
    receipt.fence > run.fence ||
    run.fence > receipt.observedThroughFence ||
    run.workload ||
    run.outcomeLost ||
    relayedPlacementRootExited(record, run) ||
    run.daemon.instance !== relay?.daemonInstance ||
    run.relayId !== relay.info.relayId ||
    relay.info.chatKey !== sessionId ||
    run.agent.pid !== pid ||
    run.agent.hostId !== receipt.hostId ||
    // Tokenless reattachment can commit a new reservation before renewing the receipt.
    ((token || run.fence === receipt.fence) && run.agent.spawnToken !== receipt.spawnToken) ||
    (process.platform === 'linux' && !token)
  ) {
    return false
  }
  const proof = await probeAgentSessionProcessIdentity({
    identity: run.agent,
    deps: { readEchoedSpawnToken: async () => token }
  })
  return proof.outcome === 'identity-matched' && keptProviderRelay(sessionId) === relay
}

export async function claudeProjectLaunch(record: AgentSessionRecord, keptHome?: string) {
  const projects = getClaudeProjectAccounts()
  if (!projects && (await protectsClaudeProject(record))) {
    throw new Error('Claude project account routing is unavailable.')
  }
  const pid = keptRunningProviderRelayPid(record.sessionId)
  const recipe = await projects?.recipe(record.location, record)
  if (recipe && pid !== null) {
    if (keptHome !== recipe.home || !(await retainedProcessMatches(record, pid))) {
      throw new Error('Orca could not verify the retained Claude account.')
    }
  } else if (recipe?.route === 'managed') {
    await projects?.check(recipe)
    await projects?.router.prepareAccount(recipe.accountId)
  }
  return {
    recipe,
    checks: {
      projectKeptPid: recipe ? pid : null,
      checkProjectAccount:
        projects &&
        record.location.executionHostId === 'local' &&
        record.location.wslDistro === null
          ? () => projects.check(recipe)
          : undefined
    },
    pin(env: Record<string, string>) {
      if (!recipe) {
        return env
      }
      const clean = withoutInheritedClaudeConfigDir(env)
      return recipe.route === 'managed' ? { ...clean, CLAUDE_CONFIG_DIR: recipe.home } : clean
    }
  }
}

export function bindClaudeProjectAccount(
  pinned?: ClaudeAccountRecipe,
  target?: ClaudeAccountRecipe
) {
  if (
    pinned &&
    target &&
    (target.home !== pinned.home ||
      target.route !== pinned.route ||
      (target.route === 'managed' &&
        pinned.route === 'managed' &&
        target.accountId !== pinned.accountId) ||
      (target.route === 'system' && target.configDir !== null))
  ) {
    throw launchAccountFencedError()
  }
  return pinned ?? target
}
