import { getClaudeProjectAccounts } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

export async function claudeProjectHome(
  agent: string,
  location: AgentSessionRecord['location'] | null,
  prior?: AgentSessionRecord
) {
  if (agent !== 'claude') {
    return undefined
  }
  const project = await getClaudeProjectAccounts()?.recipe(location, prior)
  return project && agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, project.home)
}
