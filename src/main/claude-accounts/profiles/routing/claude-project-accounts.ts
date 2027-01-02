import type { ClaudeNamingInputs } from '../../../claude/conversation-naming/claude-naming-invocation'
import { getClaudeProjectAccounts } from './claude-profile-installed-router'
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import {
  acquiredAgentSessionAccount,
  staleUnboundClaudeAccount,
  type ClaudeAccountRecipe
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '../../../../shared/bots/workspaces/bot-homes'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { resolveQualifiedFolderWorkspaceResult } from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { Store } from '../../../persistence/loading-store/store'
import { resolveClaudeDefaultHome } from '../claude-profile-paths'
import type { ClaudeProfileRouter } from './claude-profile-router'

export type ClaudeProjectAccountStore = Pick<
  Store,
  | 'getBots'
  | 'getUnreadableBots'
  | 'getSettings'
  | 'getRepos'
  | 'getFolderWorkspaces'
  | 'getProjectGroups'
>

const role = lazyZodSchema(() =>
  z.strictObject({
    source: z.enum(['system', 'managed']),
    email: z.string().trim().min(1),
    orgId: z.string().trim().min(1)
  })
)
const policy = lazyZodSchema(() =>
  z.strictObject({ root: z.string().refine(isAbsolute), work: role, personal: role })
)

export function claudeProjectIdentity(email?: string | null, orgId?: string | null): string {
  return createHash('sha256')
    .update(JSON.stringify([email?.trim().toLowerCase(), orgId?.trim().toLowerCase()]))
    .digest('hex')
}

function managedIdentity(account: ClaudeManagedAccount): string | undefined {
  return account.managedAuthRuntime === 'wsl'
    ? undefined
    : claudeProjectIdentity(account.email, account.organizationUuid)
}

async function sameAccountHome(recorded: string, canonical: string): Promise<boolean> {
  if (recorded === canonical) {
    return true
  }
  const [left, right] = await Promise.all(
    [recorded, canonical].map((path) => stat(path, { bigint: true }).catch(() => null))
  )
  return Boolean(
    left?.isDirectory() &&
    right?.isDirectory() &&
    left.ino !== 0n &&
    left.dev === right.dev &&
    left.ino === right.ino
  )
}

export class ClaudeProjectAccounts {
  private readonly configPath: string

  constructor(
    dataRoot: string,
    private readonly store: ClaudeProjectAccountStore,
    readonly router: ClaudeProfileRouter
  ) {
    this.configPath = join(dataRoot, 'claude-project-accounts.json')
  }

  private async readPolicy(): Promise<z.infer<typeof policy> | null> {
    if (this.store.getSettings().claudeProjectSeparationEnabled === false) {
      return null
    }
    const bytes = await readFile(this.configPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw new Error('Orca could not read claude-project-accounts.json.')
    })
    if (bytes === null) {
      return null
    }
    try {
      const config = policy.parse(JSON.parse(bytes))
      if (
        claudeProjectIdentity(config.work.email, config.work.orgId) ===
          claudeProjectIdentity(config.personal.email, config.personal.orgId) ||
        (config.work.source === 'system' && config.personal.source === 'system')
      ) {
        throw new Error('Both routes refer to the same Claude account.')
      }
      return config
    } catch {
      throw new Error(
        'Set an absolute root and two distinct Claude subscriptions in claude-project-accounts.json.'
      )
    }
  }

  private projectPath(workspaceId: string): string | null {
    const physical = physicalWorkspaceOf(workspaceId)
    const scope = parseWorkspaceKey(physical)
    if (scope?.type === 'folder') {
      const folder = resolveQualifiedFolderWorkspaceResult(
        {
          folderWorkspaces: this.store.getFolderWorkspaces(),
          projectGroups: this.store.getProjectGroups(),
          repos: this.store.getRepos()
        },
        scope.folderWorkspaceId,
        'local'
      )
      if (folder.kind === 'selected') {
        return folder.value.workspace.folderPath
      }
    } else {
      const worktree = scope?.worktreeId ?? physical
      if (isFloatingWorkspaceId(worktree)) {
        return null
      }
      // A linked worktree can live outside the root that owns the repository.
      const id = splitWorktreeIdForFilesystem(worktree)?.repoId
      const matches = this.store
        .getRepos()
        .filter((repo) => repo.id === id && isRepoOnCatalogHost(repo))
      if (matches.length === 1) {
        return matches[0].path
      }
    }
    throw new Error('Orca could not identify the registered project for this Claude account.')
  }

  private botChoice(workspaceId: string): { usesWork: boolean; unreadable: boolean } {
    const home = physicalWorkspaceOf(workspaceId)
    const bot = botOfHomeWorkspace(this.store.getBots(), home)
    const unreadable = bot ? null : botOfHomeWorkspace(this.store.getUnreadableBots(), home)
    return {
      usesWork: (bot ?? unreadable)?.claudeAccount !== undefined,
      unreadable: unreadable !== null
    }
  }

  async configured(): Promise<boolean> {
    return (await this.readPolicy().catch(() => true)) !== null
  }

  private managedRow(projectIdentity: string, accountId?: string) {
    const rows = this.router.savedAccounts()
    const matches = rows.filter((account) => managedIdentity(account) === projectIdentity)
    if (
      matches.length !== 1 ||
      (accountId !== undefined && accountId !== matches[0].id) ||
      rows.filter((row) => row.id === matches[0].id).length !== 1
    ) {
      throw new Error(
        'The Claude project account must match one local managed subscription in Accounts settings.'
      )
    }
    return matches[0]
  }

  private async managed(
    projectIdentity: string,
    previous?: Extract<ClaudeAccountRecipe, { route: 'managed' }>
  ) {
    const { id: accountId, managedAuthPath } = this.managedRow(projectIdentity, previous?.accountId)
    const canonical = this.router.accountHome(accountId)
    const home = managedAuthPath || canonical
    if (
      !(await sameAccountHome(home, canonical)) ||
      (previous && !(await sameAccountHome(previous.home, canonical)))
    ) {
      throw new Error('Orca could not match the recorded Claude account home.')
    }
    // Claude keys secure storage by the original path spelling, including symlinks.
    const recipe: ClaudeAccountRecipe = {
      route: 'managed',
      accountId,
      home: previous?.home ?? home,
      projectIdentity
    }
    const assertCurrent = () => {
      const row = this.managedRow(projectIdentity, accountId)
      if (
        row.managedAuthPath !== managedAuthPath ||
        this.router.accountHome(accountId) !== canonical
      ) {
        throw new Error('The Claude account home changed.')
      }
    }
    assertCurrent()
    return { recipe, assertCurrent }
  }

  async check(recipe?: ClaudeAccountRecipe) {
    if (!recipe) {
      if (await this.configured()) {
        throw new Error('Restart this Claude chat to verify its project account.')
      }
    } else if (recipe.route === 'managed' && recipe.projectIdentity) {
      return (await this.managed(recipe.projectIdentity, recipe)).assertCurrent
    } else if (
      recipe.route !== 'system' ||
      recipe.configDir !== null ||
      recipe.home !== resolveClaudeDefaultHome(this.router.userHome)
    ) {
      throw new Error('Restore the original Claude sign-in to continue this chat.')
    }
    return undefined
  }

  async recipe(
    location: AgentSessionExecutionLocation | null,
    prior?: AgentSessionRecord
  ): Promise<ClaudeAccountRecipe | undefined> {
    if (location?.executionHostId !== 'local' || location.wslDistro !== null) {
      return undefined
    }
    const previous = prior && acquiredAgentSessionAccount(prior, location.executionHostId)?.recipe
    if (previous?.projectIdentity) {
      // Home lookup and replay use the receipt. Fresh launches and sends check the live login.
      return previous
    }
    const config = await this.readPolicy()
    if (
      prior?.acquiredAccount !== undefined &&
      !previous &&
      (config || !staleUnboundClaudeAccount(prior))
    ) {
      throw new Error('Orca could not match this chat’s Claude account receipt.')
    }
    const { usesWork, unreadable } = this.botChoice(location.workspaceId)
    if (!config) {
      if (
        usesWork &&
        this.store.getSettings().claudeProjectSeparationEnabled !== false &&
        !prior?.providerHandleChain.length &&
        !previous
      ) {
        throw new Error(
          'This bot always uses the work Claude account, but claude-project-accounts.json is missing.'
        )
      }
      return undefined
    }
    if (prior?.providerHandleChain.length || previous) {
      // Both system and managed homes can change subscriptions without changing their path or ID.
      throw new Error(
        'Orca could not match this chat’s previous Claude account to a configured subscription.'
      )
    }
    if (unreadable) {
      throw new Error(
        'Orca could not read this bot’s saved settings, so it cannot tell which Claude account to use.'
      )
    }
    const project = this.projectPath(location.workspaceId)
    const [root, path] = await Promise.all([
      realpath(config.root),
      project ? realpath(project) : null
    ]).catch(() => {
      throw new Error(
        'Orca could not open the registered project or configured Claude account root.'
      )
    })
    if (!(await stat(root).catch(() => null))?.isDirectory()) {
      throw new Error('Choose a directory as the Claude project account root.')
    }
    const choice =
      usesWork || (path && isPathInsideOrEqual(root, path)) ? config.work : config.personal
    const projectIdentity = claudeProjectIdentity(choice.email, choice.orgId)
    if (choice.source === 'system') {
      return {
        route: 'system',
        home: resolveClaudeDefaultHome(this.router.userHome),
        configDir: null,
        projectIdentity
      }
    }
    return (await this.managed(projectIdentity)).recipe
  }
}

export async function protectsClaudeProject(record: AgentSessionRecord): Promise<boolean> {
  if (
    record.provider !== 'claude' ||
    record.location.executionHostId !== 'local' ||
    record.location.wslDistro !== null
  ) {
    return false
  }
  const receipt = acquiredAgentSessionAccount(record, 'local')
  return Boolean(
    receipt?.recipe.projectIdentity ||
    (record.acquiredAccount !== undefined && !receipt && !staleUnboundClaudeAccount(record)) ||
    (await getClaudeProjectAccounts()?.configured())
  )
}

export async function unprotectedClaudeCuts<T extends { record?: AgentSessionRecord | null }>(
  cuts: readonly T[]
): Promise<T[]> {
  const protectedCuts = await Promise.all(
    cuts.map(async ({ record }) => record && protectsClaudeProject(record))
  )
  return cuts.filter((_, index) => !protectedCuts[index])
}

export type ClaudeNamingTarget = Pick<ClaudeNamingInputs, 'home' | 'projectIdentity'> &
  Partial<Pick<ClaudeNamingInputs, 'command' | 'cwd'>>

export async function claudeNamingTarget(
  record: AgentSessionRecord,
  owned: ClaudeNamingInputs | undefined,
  snapshot: (record: AgentSessionRecord) => Promise<ClaudeNamingInputs>
): Promise<ClaudeNamingTarget> {
  const recipe = acquiredAgentSessionAccount(record, 'local')?.recipe
  if (recipe?.projectIdentity) {
    const projects = getClaudeProjectAccounts()
    if (
      !projects ||
      (owned && (owned.projectIdentity !== recipe.projectIdentity || owned.home !== recipe.home))
    ) {
      throw new Error('Claude naming could not verify the project account.')
    }
    await projects.check(recipe)
    return recipe
  }
  const fallback = owned ? Promise.resolve(owned) : snapshot(record)
  void fallback.catch(() => {})
  if (owned?.projectIdentity || (await protectsClaudeProject(record))) {
    throw new Error('Claude naming requires a verified project account.')
  }
  return fallback
}
