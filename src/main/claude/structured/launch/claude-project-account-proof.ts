import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  ClaudeDispatchContentError,
  claudeDispatchPrompt
} from '../dispatch/claude-structured-dispatch-content'
import { withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import { buildClaudeChildProcessEnv } from '../../child-process/claude-child-process-environment'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { CLAUDE_AUTH_ENV_VARS } from '../../../claude-accounts/runtime-auth/environment'
import { claudeProjectIdentity } from '../../../claude-accounts/profiles/routing/claude-project-accounts'
import { claudeManagedSettingsFile } from '../../configuration/claude-managed-settings-file'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import { claudeUsesExternalAuth } from '../startup/claude-external-auth'
import type { StructuredAgentSessionDispatchInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeInitializeFacts } from '../startup/claude-structured-session-startup'
import { readClaudeStructuredSessionSettings } from './claude-structured-session-acquisition-options'
import type { ClaudeStreamJsonConnection as Connection } from '../../claude-stream-json-connection'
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
    account: z
      .object({
        apiProvider: z.literal('firstParty'),
        email: z.string(),
        organization: z.string(),
        tokenSource: z.literal('claude.ai').optional(),
        subscriptionType: z.string().trim().optional(),
        apiKeySource: z.literal('none').optional()
      })
      .refine((account) => Boolean(account.tokenSource || account.subscriptionType))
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
    const dir = join(folder, '.claude')
    files.push(join(dir, 'settings.json'), join(dir, 'settings.local.json'))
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
      if (text !== null) {
        settings.parse(JSON.parse(text))
      }
    })
  )
}

export type ClaudeProjectVerifier = (
  prompt: string | null,
  connection: Connection
) => Promise<(() => void) | undefined>

export async function proveClaudeProjectLaunch(launch: ClaudeStructuredLaunch) {
  const recipe = launch.accountRecipe
  if (!recipe?.projectIdentity) {
    return undefined
  }
  const env = buildClaudeChildProcessEnv(launch.env, {
    inheritedEnv: withoutInheritedClaudeConfigDir(process.env),
    envToDelete: launch.envToDelete
  })
  const pathKey = (path: string) => normalizeRuntimePathForLocalPlatform(path, process.platform)
  const verify = async () => {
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
      throw new Error('Remove conflicting Claude authentication environment variables.')
    }
    const assertCurrent = await launch.checkProjectAccount?.()
    if (recipe.route === 'managed' && !assertCurrent) {
      throw new Error('Claude could not verify the saved project account.')
    }
    await assertSubscriptionSettings(env, recipe.home, launch.cwd).catch(() => {
      throw new Error('Check Claude settings for auth overrides or invalid JSON.')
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
        const { configDirectory, email, orgId, orgName } = status.parse(JSON.parse(result.stdout))
        if (
          pathKey(configDirectory) === pathKey(recipe.home) &&
          claudeProjectIdentity(email, orgId) === recipe.projectIdentity
        ) {
          return { identity: claudeProjectIdentity(email, orgName), assertCurrent }
        }
      } catch {
        // This CLI did not establish the assigned subscription.
      }
    }
    throw new Error(
      'Claude could not verify the assigned subscription. Restore its sign-in and retry with an up-to-date CLI.'
    )
  }
  const fresh = launch.projectKeptPid ? undefined : await verify()
  fresh?.assertCurrent?.()
  let initialized: { connection: Connection; identity: string; timeoutMs?: number } | undefined
  return {
    async verify(prompt: string | null, connection: Connection) {
      if (!initialized || connection !== initialized.connection) {
        throw new Error('Claude has not verified the project account.')
      }
      // Refuse new input without closing a retained agent that may still owe work.
      const kept = keptClaudeAgentRelay(connection)
      const root = kept?.rootAuth
      if (kept && (!root || root.externalApiKey || root.sessionId !== launch.providerSessionId)) {
        throw new Error('Finish active work and restart to verify the Claude sign-in.')
      }
      if (/^\/(?:login|logout|resume)(?:\s|$)/i.test(prompt ?? '')) {
        throw new Error('Use Orca’s account settings and chat resume for this chat.')
      }
      await assertEffectiveSettings(connection, initialized.timeoutMs)
      const current = await verify()
      if (current.identity !== initialized.identity) {
        throw new Error('The Claude account changed. Restore the original sign-in for this chat.')
      }
      return current.assertCurrent
    },
    async assertInitialization(facts: ClaudeInitializeFacts, connection: Connection) {
      const kept = keptClaudeAgentRelay(connection)
      const account = initialize.safeParse(facts.initialization).data?.account
      const identity = account && claudeProjectIdentity(account.email, account.organization)
      if (
        !identity ||
        claudeUsesExternalAuth({ init: facts.init }) ||
        claudeUsesExternalAuth(facts) ||
        (kept
          ? !launch.projectKeptPid || connection.pid !== launch.projectKeptPid
          : identity !== fresh?.identity)
      ) {
        // A retained agent can replay without ever being authorized for input.
        if (kept) {
          return
        }
        throw new Error('Claude initialized under a different or unverifiable project account.')
      }
      if (!kept) {
        await assertEffectiveSettings(connection, facts.requestTimeoutMs)
      }
      initialized = { connection, identity, timeoutMs: facts.requestTimeoutMs }
    }
  }
}

async function assertEffectiveSettings(connection: Connection, timeoutMs?: number) {
  const settings = await readClaudeStructuredSessionSettings(connection, timeoutMs)
  if (claudeUsesExternalAuth({ settings }) || !effectiveSettings.safeParse(settings).success) {
    throw new Error('Claude could not verify the effective project account settings.')
  }
}

export function prepareClaudeDispatch<Choices extends object>(
  session: ClaudeSession,
  content: readonly unknown[],
  input: Partial<StructuredAgentSessionDispatchInput>,
  prepare: (() => Promise<Choices>) | undefined,
  checkTarget: () => void
) {
  const { verifyProjectAccount: verify, accountRecipe } = session.initialization
  const bound = accountRecipe?.projectIdentity
  if (!prepare && !verify && !bound) {
    return undefined
  }
  const reject = (message: string) =>
    new ClaudeDispatchContentError(
      message,
      agentSessionFailureFact('providerRejected', { detail: providerDiagnostic(message, 'person') })
    )
  const connection = session.connection
  let checkRow: (() => void) | undefined
  const assertCurrent = () => {
    input.signal?.throwIfAborted()
    if (
      !verify ||
      (bound &&
        (input.isCurrent?.() === false ||
          session.connection !== connection ||
          connection.closed ||
          connection.faulted ||
          connection.handedOff ||
          connection.exitVerdict?.root === 'exited'))
    ) {
      throw reject('Claude has not verified the project account.')
    }
    if (bound && (session.translator?.usesExternalAuth?.() ?? session.usesExternalAuth) !== false) {
      throw reject('Claude could not verify subscription authentication for this project account.')
    }
    try {
      checkRow?.()
    } catch {
      throw reject('The saved Claude project account changed.')
    }
    checkTarget()
    return verify
  }
  const validate = async () => {
    const check = assertCurrent()
    try {
      checkRow = await check(claudeDispatchPrompt(content), connection)
    } catch (error) {
      input.signal?.throwIfAborted()
      throw reject(error instanceof Error ? error.message : 'Claude account verification failed.')
    }
  }
  return async () => {
    if (bound && prepare) {
      await validate()
      assertCurrent()
    }
    const choices: Partial<Choices> = (await prepare?.()) ?? {}
    input.signal?.throwIfAborted()
    if (!bound && verify) {
      await validate()
      input.signal?.throwIfAborted()
    }
    return {
      ...choices,
      verify: bound ? validate : undefined,
      assertCurrent: bound ? assertCurrent : checkTarget
    }
  }
}
