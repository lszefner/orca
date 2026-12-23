import { dirname, join } from 'node:path'
import { realpathSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { claudeManagedSettingsFile } from '../../claude/configuration/claude-managed-settings-file'
import { readClaudeProfileObject } from '../profiles/claude-profile-paths'
import { CLAUDE_WORKSPACE_AUTH_ENV_VARS } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { normalizeRuntimePathForLocalPlatform } from '../../../shared/file-access/cross-platform-path'
import { withCliRuntimeOnPathAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import type { ClaudeAccountRecipe } from '../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { claudeWorkspaceIdentity } from '../selection/claude-workspace-account'
import { resolveClaudeCommandAsync } from '../../codex-cli/command'
import { z } from 'zod'

export function pinClaudeWorkspaceAccount(
  env: NodeJS.ProcessEnv,
  recipe: ClaudeAccountRecipe
): void {
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'CLAUDE_CONFIG_DIR') {
      delete env[key]
    }
  }
  const configDir = recipe.route === 'managed' ? recipe.home : recipe.configDir
  if (configDir) {
    env.CLAUDE_CONFIG_DIR = configDir
  }
}

export function assertClaudeWorkspaceAuth(
  env: NodeJS.ProcessEnv,
  home: string,
  cwd?: string,
  launchOptions?: string | readonly string[]
): void {
  const conflict = (values: object): boolean =>
    Object.entries(values).some(
      ([key, value]) =>
        value && CLAUDE_WORKSPACE_AUTH_ENV_VARS.some((name) => name === key.toUpperCase())
    )
  const options = typeof launchOptions === 'string' ? launchOptions : launchOptions?.join(' ')
  if (
    conflict(env) ||
    (options && /(?:^|\s|["'])(?:--settings|--setting-sources)(?=$|\s|[="'\u2019])/.test(options))
  ) {
    throw new Error(
      'Remove conflicting Claude authentication variables or launch settings to use the project account.'
    )
  }
  const files = [
    claudeManagedSettingsFile(env),
    join(home, 'settings.json'),
    join(home, '.claude.json'),
    join(home, '.config.json')
  ]
  for (let folder = cwd && realpathSync.native(cwd); folder; folder = dirname(folder)) {
    files.push(
      join(folder, '.claude', 'settings.json'),
      join(folder, '.claude', 'settings.local.json')
    )
    if (folder === dirname(folder)) {
      break
    }
  }
  for (const file of files) {
    const config = readClaudeProfileObject(file)
    if (config.kind === 'unavailable') {
      throw new Error(`Orca could not check Claude authentication settings in ${file}.`)
    }
    if (config.kind === 'present') {
      const { apiKeyHelper, env: configuredEnv } = config.value
      if (
        apiKeyHelper ||
        (configuredEnv &&
          typeof configuredEnv === 'object' &&
          (conflict(configuredEnv) || Object.hasOwn(configuredEnv, 'CLAUDE_CONFIG_DIR')))
      ) {
        throw new Error(
          `Remove conflicting Claude authentication settings in ${file} to use the project account.`
        )
      }
    }
  }
}

export async function assertClaudeWorkspaceCliAccount(
  program: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  recipe: ClaudeAccountRecipe
): Promise<string> {
  const launchEnv = { ...env }
  pinClaudeWorkspaceAccount(launchEnv, recipe)
  const result = await runProcess({
    program,
    args: ['auth', 'status'],
    cwd,
    env: await withCliRuntimeOnPathAsync(program, launchEnv),
    timeoutMs: 5_000,
    maxOutputBytes: 16_384
  }).catch(() => null)
  if (result?.code === 0 && !result.timedOut && !result.outputTruncated) {
    try {
      const { authMethod, apiProvider, configDirectory, email, orgId, orgName } = JSON.parse(
        result.stdout
      )
      const pathKey = (value: string): string =>
        normalizeRuntimePathForLocalPlatform(value, process.platform)
      if (
        authMethod === 'claude.ai' &&
        apiProvider === 'firstParty' &&
        typeof configDirectory === 'string' &&
        pathKey(configDirectory) === pathKey(recipe.home) &&
        typeof email === 'string' &&
        typeof orgId === 'string' &&
        typeof orgName === 'string' &&
        recipe.workspaceIdentity &&
        claudeWorkspaceIdentity(email, orgId) === recipe.workspaceIdentity
      ) {
        const initializedIdentity = claudeWorkspaceIdentity(email, orgName)
        if (initializedIdentity) {
          return initializedIdentity
        }
      }
    } catch {
      // The command must establish the account before the chat can send any content.
    }
  }
  throw new Error(
    'Claude could not verify the assigned subscription. Check the original sign-in and use an up-to-date Claude Code CLI.'
  )
}

export async function assertStandardClaudeWorkspaceAccount(
  cwd: string,
  env: NodeJS.ProcessEnv,
  recipe: ClaudeAccountRecipe,
  launchOptions?: string
): Promise<void> {
  assertClaudeWorkspaceAuth(env, recipe.home, cwd, launchOptions)
  const command = await resolveClaudeCommandAsync({
    pathEnv: env.PATH ?? env.Path,
    homePath: process.platform === 'win32' ? (env.USERPROFILE ?? env.HOME) : env.HOME
  })
  await assertClaudeWorkspaceCliAccount(command, cwd, env, recipe)
}

const initializationAccount = z.object({
  account: z.object({
    email: z.string(),
    organization: z.string(),
    apiProvider: z.literal('firstParty'),
    apiKeySource: z.string().optional()
  })
})

export function assertClaudeWorkspaceInitialization(
  initialization: unknown,
  expected: string
): void {
  const parsed = initializationAccount.safeParse(initialization)
  const account = parsed.data?.account
  if (
    account?.apiProvider !== 'firstParty' ||
    (account.apiKeySource && account.apiKeySource !== 'none') ||
    claudeWorkspaceIdentity(account.email, account.organization) !== expected
  ) {
    throw new Error(
      'Claude started under a different or unverifiable project account. Restore the original sign-in and retry.'
    )
  }
}
