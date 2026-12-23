import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  CLAUDE_WORKSPACE_ACCOUNT_ID_ENV,
  CLAUDE_WORKSPACE_CONFIG_DIR_ENV,
  CLAUDE_WORKSPACE_IDENTITY_ENV,
  CLAUDE_WORKSPACE_RESUME_ID_ENV,
  CLAUDE_WORKSPACE_VERIFY_NODE_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  assertClaudeWorkspaceAuth,
  assertStandardClaudeWorkspaceAccount,
  pinClaudeWorkspaceAccount
} from '../../../claude-accounts/runtime-auth/claude-workspace-auth'
import { resolveLoginShellEnvironment } from '../../../startup/shell-environment/login-shell-environment'
import { CLAUDE_WORKSPACE_SYSTEM_ACCOUNT } from '../../../claude-accounts/selection/claude-workspace-account'
import type { Store } from '../../../persistence/loading-store/store'
import { savedResumeRecord } from './saved-resume-admission'

export function savedClaudeWorkspaceTerminal(
  store: Store | undefined,
  workspaceId: string | undefined,
  resume: AgentProviderSessionMetadata | undefined,
  paneKey: string | null
): SleepingAgentSessionRecord | undefined {
  if (!store) {
    return undefined
  }
  if (!resume) {
    const record = savedResumeRecord(store, paneKey)
    return record?.agent === 'claude' && record.worktreeId === workspaceId ? record : undefined
  }
  const saved = store.getWorkspaceSession('local')?.sleepingAgentSessionsByPaneKey
  const matches = Object.values(saved ?? {}).filter(
    (record) =>
      record.agent === 'claude' &&
      record.worktreeId === workspaceId &&
      record.providerSession.id === resume.id &&
      claudeHasBoundTerminalResume(record)
  )
  const signatures = new Set(
    matches.map((record) => {
      const env = record.launchConfig?.agentEnv
      return JSON.stringify([
        env?.[CLAUDE_WORKSPACE_ACCOUNT_ID_ENV],
        env?.[CLAUDE_WORKSPACE_CONFIG_DIR_ENV],
        env?.[CLAUDE_WORKSPACE_IDENTITY_ENV]
      ])
    })
  )
  return signatures.size === 1 ? matches[0] : undefined
}

export function claudeHasBoundTerminalResume(
  record: SleepingAgentSessionRecord | undefined
): boolean {
  return Boolean(record?.launchConfig?.agentEnv[CLAUDE_WORKSPACE_IDENTITY_ENV])
}

export async function claudeWorkspacePtyEnv(args: {
  workspaceId?: string
  cwd?: string
  command?: string
  env?: Record<string, string>
  cli: boolean
  launchConfig?: SleepingAgentLaunchConfig
  resume?: AgentProviderSessionMetadata
  saved?: SleepingAgentSessionRecord
}): Promise<
  | {
      env: Record<string, string>
      launchConfig?: SleepingAgentLaunchConfig
      system?: boolean
    }
  | undefined
> {
  const router = getClaudeProfileRouter()
  const baseEnv = { ...args.env }
  delete baseEnv[CLAUDE_WORKSPACE_ACCOUNT_ID_ENV]
  delete baseEnv[CLAUDE_WORKSPACE_CONFIG_DIR_ENV]
  delete baseEnv[CLAUDE_WORKSPACE_IDENTITY_ENV]
  delete baseEnv[CLAUDE_WORKSPACE_RESUME_ID_ENV]
  delete baseEnv[CLAUDE_WORKSPACE_VERIFY_NODE_ENV]
  const unavailable = () => ({
    env: {
      ...baseEnv,
      [CLAUDE_WORKSPACE_CONFIG_DIR_ENV]: 'unavailable',
      [CLAUDE_WORKSPACE_IDENTITY_ENV]: ''
    }
  })
  const original = args.saved?.launchConfig?.agentEnv
  const originalIdentity = original?.[CLAUDE_WORKSPACE_IDENTITY_ENV]
  const originalAccount = original?.[CLAUDE_WORKSPACE_ACCOUNT_ID_ENV]
  let accountId: string | undefined
  try {
    accountId = router?.workspaceAccountId(args.workspaceId)
  } catch (error) {
    if (args.cli) {
      throw error
    }
    return unavailable()
  }
  if (!router || (accountId === undefined && !originalIdentity)) {
    return undefined
  }
  try {
    const chosen = accountId ?? originalAccount
    if (!chosen) {
      throw new Error(
        'This terminal has no verified Claude account. Start a new Claude session in the project.'
      )
    }
    const recipe =
      accountId === undefined
        ? router.workspaceAccountEnrollment(chosen).recipe
        : router.workspaceAccountRecipe(chosen)
    const fingerprint = recipe.workspaceIdentity
    if (
      (args.resume || args.saved) &&
      (!originalIdentity ||
        originalAccount !== chosen ||
        originalIdentity !== fingerprint ||
        original?.[CLAUDE_WORKSPACE_CONFIG_DIR_ENV] !==
          (recipe.route === 'system' ? 'system' : recipe.home))
    ) {
      throw new Error(
        'This terminal has no matching verified Claude account. Start a new Claude session for the assigned account.'
      )
    }
    const coordinates = {
      [CLAUDE_WORKSPACE_CONFIG_DIR_ENV]: recipe.route === 'system' ? 'system' : recipe.home,
      [CLAUDE_WORKSPACE_ACCOUNT_ID_ENV]: chosen,
      [CLAUDE_WORKSPACE_IDENTITY_ENV]: fingerprint ?? ''
    }
    const env = {
      ...baseEnv,
      ...coordinates,
      [CLAUDE_WORKSPACE_VERIFY_NODE_ENV]: process.execPath,
      [CLAUDE_WORKSPACE_RESUME_ID_ENV]: args.resume?.id ?? args.saved?.providerSession.id ?? ''
    }
    pinClaudeWorkspaceAccount(env, recipe)
    if (!args.cli) {
      assertClaudeWorkspaceAuth({}, recipe.home, args.cwd)
      return { env, system: recipe.route === 'system' }
    }
    const cwd = args.cwd
    if (!cwd) {
      throw new Error('Orca could not verify the launch folder for this Claude account.')
    }
    if (
      args.launchConfig?.agentCommand ||
      (!args.resume && /(?:^|\s)(?:--resume|--continue|-r|-c)(?:\s|=|$)/.test(args.command ?? ''))
    ) {
      throw new Error(
        'Use Orca’s standard Claude launcher and saved-session resume to verify the project account.'
      )
    }
    await router.prepareWorkspaceLaunch(recipe)
    const effectiveEnv: NodeJS.ProcessEnv = { ...(await resolveLoginShellEnvironment()), ...env }
    pinClaudeWorkspaceAccount(effectiveEnv, recipe)
    await assertStandardClaudeWorkspaceAccount(cwd, effectiveEnv, recipe, args.command)
    return {
      env,
      system: chosen === CLAUDE_WORKSPACE_SYSTEM_ACCOUNT,
      launchConfig: {
        agentArgs: '',
        ...args.launchConfig,
        agentEnv: { ...args.launchConfig?.agentEnv, ...coordinates }
      }
    }
  } catch (error) {
    if (args.cli) {
      throw error
    }
    return unavailable()
  }
}
