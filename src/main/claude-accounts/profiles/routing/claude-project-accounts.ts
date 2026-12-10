import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import {
  acquiredAgentSessionAccount,
  type ClaudeAccountRecipe
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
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
  'getSettings' | 'getRepos' | 'getFolderWorkspaces' | 'getProjectGroups'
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

export class ClaudeProjectAccounts {
  private readonly configPath: string

  constructor(
    dataRoot: string,
    private readonly store: ClaudeProjectAccountStore,
    private readonly router: ClaudeProfileRouter
  ) {
    this.configPath = join(dataRoot, 'claude-project-accounts.json')
  }

  private async readPolicy(): Promise<z.infer<typeof policy> | null> {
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

  async recipe(
    location: AgentSessionExecutionLocation | null,
    prior?: AgentSessionRecord
  ): Promise<ClaudeAccountRecipe | undefined> {
    if (location?.executionHostId !== 'local' || location.wslDistro !== null) {
      return undefined
    }
    const previous = prior && acquiredAgentSessionAccount(prior)?.recipe
    if (previous?.projectIdentity) {
      return previous
    }
    const config = await this.readPolicy()
    if (!config) {
      return undefined
    }
    if (prior?.providerHandleChain.length) {
      throw new Error(
        'This chat has no verified project account. Start a new Claude chat for the project.'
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
    const choice = path && isPathInsideOrEqual(root, path) ? config.work : config.personal
    const projectIdentity = claudeProjectIdentity(choice.email, choice.orgId)
    if (choice.source === 'system') {
      return {
        route: 'system',
        home: resolveClaudeDefaultHome(this.router.userHome),
        configDir: null,
        projectIdentity
      }
    }
    const matches = this.store
      .getSettings()
      .claudeManagedAccounts.filter(
        (account) =>
          account.managedAuthRuntime !== 'wsl' &&
          claudeProjectIdentity(account.email, account.organizationUuid) === projectIdentity
      )
    if (matches.length !== 1) {
      throw new Error(
        'The Claude project account must match one local managed subscription in Accounts settings.'
      )
    }
    const accountId = matches[0].id
    return {
      route: 'managed',
      accountId,
      home: this.router.accountHome(accountId),
      projectIdentity
    }
  }

  async prepare(recipe: ClaudeAccountRecipe): Promise<void> {
    if (recipe.route === 'managed') {
      const account = this.router.savedAccount(recipe.accountId)
      if (
        !account ||
        account.managedAuthRuntime === 'wsl' ||
        claudeProjectIdentity(account.email, account.organizationUuid) !== recipe.projectIdentity ||
        this.router.accountHome(recipe.accountId) !== recipe.home
      ) {
        throw new Error('Restore the original managed Claude sign-in to continue this chat.')
      }
      await this.router.prepareAccount(recipe.accountId)
    }
  }
}
