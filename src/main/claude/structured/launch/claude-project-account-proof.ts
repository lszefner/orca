import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  ClaudeDispatchContentError,
  claudeDispatchPrompt
} from '../dispatch/claude-structured-dispatch-content'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  keptRunningProviderRelayPid,
  keptProviderRelaySpawnToken
} from '../../../provider-relay/app-provider-relays'
import { getClaudeProjectAccounts } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import { buildClaudeChildProcessEnv } from '../../child-process/claude-child-process-environment'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { CLAUDE_AUTH_ENV_VARS } from '../../../claude-accounts/runtime-auth/environment'
import {
  claudeProjectIdentity,
  protectsClaudeProject
} from '../../../claude-accounts/profiles/routing/claude-project-accounts'
import { claudeManagedSettingsFile } from '../../configuration/claude-managed-settings-file'
import { claudeUsesExternalAuth } from '../startup/claude-external-auth'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeInitializeFacts } from '../startup/claude-structured-session-startup'
import { readClaudeStructuredSessionSettings } from './claude-structured-session-acquisition-options'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-resolution'

const overridingEnv = new Set<string>([
  ...CLAUDE_AUTH_ENV_VARS,
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_PROFILE',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GCP',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_PROCESS_WRAPPER',
  'CLAUDE_CODE_MANAGED_SETTINGS_PATH',
  'CLAUDE_CODE_REMOTE_SETTINGS_PATH',
  'CLAUDE_CODE_CUSTOM_OAUTH_URL',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR'
])

const settings = lazyZodSchema(() =>
  z
    .object({
      apiKeyHelper: z.unknown().optional(),
      env: z.record(z.string(), z.unknown()).optional()
    })
    .refine(
      ({ apiKeyHelper, env }) =>
        !apiKeyHelper &&
        (!env ||
          (!hasOverride(env) &&
            !Object.keys(env).some((key) => key.toUpperCase() === 'CLAUDE_CONFIG_DIR')))
    )
)
const effectiveSettings = lazyZodSchema(() => z.object({ effective: settings }))
const status = lazyZodSchema(() =>
  z.object({
    loggedIn: z.literal(true),
    authMethod: z.literal('claude.ai'),
    apiProvider: z.literal('firstParty'),
    configDirectory: z.string().min(1),
    email: z.string().trim().min(1),
    orgId: z.string().trim().min(1),
    orgName: z.string().trim().min(1)
  })
)
const initialize = lazyZodSchema(() =>
  z.object({
    account: z.object({
      apiProvider: z.literal('firstParty'),
      email: z.string(),
      organization: z.string(),
      tokenSource: z.literal('claude.ai'),
      apiKeySource: z.literal('none').optional()
    })
  })
)

function hasOverride(env: Record<string, unknown>): boolean {
  return Object.entries(env).some(([name, value]) => value && overridingEnv.has(name.toUpperCase()))
}

async function assertSubscriptionSettings(
  env: Record<string, string>,
  home: string,
  cwd: string
): Promise<void> {
  const files = [claudeManagedSettingsFile(env), join(home, 'settings.json')]
  for (let folder = await realpath(cwd); ; folder = dirname(folder)) {
    files.push(
      join(folder, '.claude', 'settings.json'),
      join(folder, '.claude', 'settings.local.json')
    )
    if (folder === dirname(folder)) {
      break
    }
  }
  await Promise.all(
    files.map(async (file) => {
      const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
          return null
        }
        throw error
      })
      if (text === null) {
        return
      }
      if (!settings.safeParse(JSON.parse(text)).success) {
        throw new Error('Conflicting Claude settings.')
      }
    })
  )
}

export async function proveClaudeProjectLaunch(launch: ClaudeStructuredLaunch): Promise<
  | {
      verify(prompt: string | null): Promise<void>
      assertInitialization(
        facts: ClaudeInitializeFacts,
        connection: ClaudeStreamJsonConnection
      ): Promise<void>
    }
  | undefined
> {
  const recipe = launch.accountRecipe
  if (!recipe?.projectIdentity) {
    return undefined
  }
  const env = buildClaudeChildProcessEnv(launch.env, {
    inheritedEnv: withoutInheritedClaudeConfigDir(process.env),
    envToDelete: launch.envToDelete
  })
  if (
    launch.configuredProgram ||
    launch.prefixArgs?.some((arg) => /^--settings(?:=|$)/.test(arg)) ||
    Object.hasOwn(launch.options.extraArgs ?? {}, 'settings')
  ) {
    throw new Error('Use the standard Claude Code command and settings for this project account.')
  }
  if (
    hasOverride(env) ||
    launch.claudeConfigDir !== recipe.home ||
    env.CLAUDE_CONFIG_DIR !== (recipe.route === 'managed' ? recipe.home : undefined)
  ) {
    throw new Error(
      'Remove conflicting Claude authentication environment variables for this project chat.'
    )
  }
  const pathKey = (path: string) => normalizeRuntimePathForLocalPlatform(path, process.platform)
  const verify = async (): Promise<string> => {
    await launch.checkProjectAccount?.()
    await assertSubscriptionSettings(env, recipe.home, launch.cwd).catch(() => {
      throw new Error(
        'Check Claude settings for an API key helper, account override or invalid JSON.'
      )
    })
    const result = await runProcess({
      program: launch.pathToClaudeCodeExecutable,
      args: [...(launch.prefixArgs ?? []), 'auth', 'status'],
      cwd: launch.cwd,
      env,
      timeoutMs: 5000,
      maxOutputBytes: 16_384
    }).catch(() => null)
    if (result?.code === 0 && !result.timedOut && !result.outputTruncated) {
      try {
        const credentials = status.parse(JSON.parse(result.stdout))
        if (
          pathKey(credentials.configDirectory) === pathKey(recipe.home) &&
          claudeProjectIdentity(credentials.email, credentials.orgId) === recipe.projectIdentity
        ) {
          return claudeProjectIdentity(credentials.email, credentials.orgName)
        }
      } catch {
        // This CLI did not establish the assigned subscription.
      }
    }
    throw new Error(
      'Claude could not verify the assigned subscription. Restore its sign-in and retry with an up-to-date CLI.'
    )
  }
  const expected = await verify()
  let initialized = false
  return {
    async verify(prompt) {
      if (!initialized) {
        throw new Error('Claude has not verified the project account.')
      }
      if (/^\/(?:login|logout|resume)(?:\s|$)/i.test(prompt ?? '')) {
        throw new Error(
          'Use Orca’s account settings and chat resume for this project conversation.'
        )
      }
      if ((await verify()) !== expected) {
        throw new Error('The Claude account changed. Restore the original sign-in for this chat.')
      }
    },
    async assertInitialization(facts, connection) {
      const account = initialize.safeParse(facts.initialization).data?.account
      if (
        claudeUsesExternalAuth(facts) ||
        !account ||
        claudeProjectIdentity(account.email, account.organization) !== expected
      ) {
        throw new Error('Claude initialized under a different or unverifiable project account.')
      }
      const settings = await readClaudeStructuredSessionSettings(connection, facts.requestTimeoutMs)
      if (claudeUsesExternalAuth({ settings }) || !effectiveSettings.safeParse(settings).success) {
        throw new Error('Claude could not verify the effective project account settings.')
      }
      initialized = true
    }
  }
}

export async function claudeProjectLaunch(record: AgentSessionRecord, keptHome?: string) {
  const projects = getClaudeProjectAccounts()
  if (!projects && (await protectsClaudeProject(record))) {
    throw new Error('Claude project account routing is unavailable.')
  }
  const recipe = await projects?.recipe(record.location, record)
  if (
    recipe &&
    keptRunningProviderRelayPid(record.sessionId) !== null &&
    (keptHome !== recipe.home || !keptProviderRelaySpawnToken(record.sessionId))
  ) {
    throw new Error('Orca could not verify the retained Claude account.')
  }
  return {
    recipe,
    check:
      projects && record.location.executionHostId === 'local' && record.location.wslDistro === null
        ? () => projects.check(recipe)
        : undefined,
    async prepare(env: Record<string, string>) {
      if (recipe?.route === 'managed') {
        await projects?.router.prepareAccount(recipe.accountId)
      }
      return this.pin(env)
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

export function prepareClaudeProjectDispatch(
  session: ClaudeSession,
  content: readonly unknown[],
  before?: () => Promise<{ steers: boolean }>
) {
  const { verifyProjectAccount: verify, accountRecipe } = session.initialization
  if (!verify) {
    return before
  }
  return async () => {
    const result = await before?.()
    try {
      await verify(claudeDispatchPrompt(content))
      if (accountRecipe?.projectIdentity && session.usesExternalAuth) {
        throw new Error('Claude reported external authentication for this project account.')
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Claude account verification failed.'
      throw new ClaudeDispatchContentError(
        message,
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(message, 'person')
        })
      )
    }
    return result ?? { steers: false }
  }
}
