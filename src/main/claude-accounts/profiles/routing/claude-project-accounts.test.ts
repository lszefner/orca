import { claudeProjectLaunch } from '../../../claude/structured/launch/claude-project-launch'
import { keptClaudeAgentAccountHome } from '../../../claude/relay/claude-kept-agent-account'
import { readProcessStartTimeMs } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import {
  fakeProviderRelayChannel,
  EMPTY_RELAY_ATTACH
} from '../../../provider-relay/fake-provider-relay-channel.test-fixture'
import {
  rememberKeptProviderRelay,
  forgetKeptProviderRelay
} from '../../../provider-relay/provider-relay-launch-inventory'
import { installClaudeProfileRouter } from './claude-profile-installed-router'
import { resolveObservedClaudeFolderSummary } from '../../selection/observed-claude-managed-login'
import {
  commitAgentSessionProcessIdentity,
  withLease
} from '../../../runtime/agent-session/ownership/agent-session-lease-transitions'
import { applyAgentSessionOwnerProof } from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  acquiredAccountAcrossLease,
  withAcquiredAgentSessionAccount
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { BotSchema } from '../../../../shared/bots/core/bot-record-schemas'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { ClaudeProjectAccounts, protectsClaudeProject } from './claude-project-accounts'
import { ClaudeProfileRouter } from './claude-profile-router'
import type { UnreadableBot } from '../../../persistence/loading-store/bot-state/bot-persistence'

it('binds a linked worktree by the registered root and keeps its verified account after a restart', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'orca-project-accounts-'))
  try {
    const workRoot = join(temp, 'Opereit')
    const workRepo = join(workRoot, 'project')
    const personalRepo = join(temp, 'Opereit-personal')
    const child = join(temp, 'orca', 'child')
    await Promise.all(
      [workRepo, personalRepo, child].map((path) => mkdir(path, { recursive: true }))
    )
    const roles = {
      work: { source: 'system', email: 'work@example.test', orgId: 'company' },
      personal: { source: 'managed', email: 'personal@example.test', orgId: 'own' }
    }
    const configure = (root: string) =>
      writeFile(join(temp, 'claude-project-accounts.json'), JSON.stringify({ root, ...roles }))
    await configure(workRoot)

    const settings = getDefaultSettings(temp)
    settings.claudeManagedAccounts = [
      {
        id: 'my-managed-account',
        email: roles.personal.email,
        organizationUuid: roles.personal.orgId,
        managedAuthRuntime: 'host',
        managedAuthPath: '',
        authMethod: 'subscription-oauth',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ]
    const router = new ClaudeProfileRouter({
      dataRoot: temp,
      userHome: temp,
      getSettings: () => settings,
      env: {}
    })
    const managedHome = router.accountHome('my-managed-account')
    const signInHome = join(temp, 'managed-sign-in')
    await mkdir(managedHome, { recursive: true })
    await symlink(managedHome, signInHome, 'junction')
    settings.claudeManagedAccounts[0].managedAuthPath = signInHome
    const repos = [
      { id: 'work', path: workRepo, displayName: 'Work', badgeColor: '', addedAt: 1 },
      { id: 'personal', path: personalRepo, displayName: 'Personal', badgeColor: '', addedAt: 1 }
    ]
    const botHome = (id: string): FolderWorkspace => ({
      id,
      projectGroupId: 'bots',
      name: id,
      folderPath: join(temp, '.orca', 'bots', id),
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    })
    const homes = [botHome('work-bot'), botHome('plain-bot')]
    await Promise.all(homes.map(({ folderPath }) => mkdir(folderPath, { recursive: true })))
    let unreadableBots: UnreadableBot[] = []
    const bots = homes.map(({ id }) => makeTestBot({ id, folderWorkspaceId: id }))
    const routes = new ClaudeProjectAccounts(
      temp,
      {
        getBots: () => bots,
        getUnreadableBots: () => unreadableBots,
        getRepos: () => repos,
        getSettings: () => settings,
        getFolderWorkspaces: () => homes,
        getProjectGroups: () => []
      },
      router
    )
    const chat = agentSessionRecordFixture()
    chat.location.workspaceId = composeWorktreeId('work', child)
    const personal = { ...chat.location, workspaceId: composeWorktreeId('personal', personalRepo) }
    const [work, own] = await Promise.all([routes.recipe(chat.location), routes.recipe(personal)])
    expect(work).toMatchObject({ route: 'system', home: join(temp, '.claude'), configDir: null })
    expect(own).toMatchObject({
      route: 'managed',
      accountId: 'my-managed-account',
      home: signInHome
    })
    await expect(routes.recipe(chat.location, chat)).rejects.toThrow('could not match')

    const inHome = (workspaceId: string) => ({
      ...chat.location,
      workspaceKind: 'folder' as const,
      workspaceId
    })
    const workBot = inHome(folderWorkspaceKey('work-bot'))
    const boundToPersonal = withAcquiredAgentSessionAccount(
      { ...chat, location: workBot },
      { generation: 'first', recipe: (await routes.recipe(workBot))! }
    )
    bots[0] = { ...bots[0], claudeAccount: 'work' }
    await expect(routes.recipe(workBot)).resolves.toEqual(work)
    const teammate = { folderWorkspaceId: 'work-bot', botId: 'work-bot', accountId: 'mate' }
    await expect(routes.recipe(inHome(personWorkspaceKey(teammate)))).resolves.toEqual(work)
    await expect(routes.recipe(inHome(folderWorkspaceKey('plain-bot')))).resolves.toEqual(own)
    await expect(routes.recipe(personal)).resolves.toEqual(own)
    await expect(routes.recipe(workBot, boundToPersonal)).resolves.toEqual(own)
    settings.claudeProjectSeparationEnabled = false
    await expect(routes.recipe(workBot)).resolves.toBeUndefined()
    await expect(routes.recipe(workBot, boundToPersonal)).resolves.toEqual(own)
    settings.claudeProjectSeparationEnabled = true
    unreadableBots = bots.splice(0)
    await expect(routes.recipe(workBot)).rejects.toThrow('could not read this bot')
    await expect(routes.recipe(inHome(folderWorkspaceKey('plain-bot')))).rejects.toThrow(
      'could not read this bot'
    )
    await expect(routes.recipe(personal)).resolves.toEqual(own)
    await expect(routes.recipe(workBot, boundToPersonal)).resolves.toEqual(own)
    settings.claudeProjectSeparationEnabled = false
    await expect(routes.recipe(workBot)).resolves.toBeUndefined()
    settings.claudeProjectSeparationEnabled = true
    bots.push(...homes.map(({ id }) => makeTestBot({ id, folderWorkspaceId: id })))
    await expect(routes.recipe(workBot)).resolves.toEqual(own)
    bots[0] = { ...bots[0], claudeAccount: 'work' }
    unreadableBots = []
    await rm(join(temp, 'claude-project-accounts.json'))
    await expect(routes.recipe(workBot)).rejects.toThrow('always uses the work Claude account')
    await expect(routes.recipe(personal)).resolves.toBeUndefined()
    await configure(workRoot)
    expect(BotSchema.parse({ ...bots[0], claudeAccount: 'damaged' }).claudeAccount).toBe('work')
    expect(BotSchema.parse(bots[1]).claudeAccount).toBeUndefined()

    const { projectIdentity: _work, ...legacySystem } = work!
    const { projectIdentity: _personal, ...legacyManaged } = own!
    const adopt = (recipe: NonNullable<typeof own>, location = chat.location) =>
      withAcquiredAgentSessionAccount({ ...chat, location }, { generation: 'legacy', recipe })
    roles.work.email = 'replacement@example.test'
    await configure(workRoot)
    await expect(routes.recipe(personal, adopt(legacySystem, personal))).rejects.toThrow(
      'could not match'
    )
    // v1.4.304 stored SHA-256 of the normalized email and organization UUID.
    const original = '94add50c7799fca3e5cd7ff91d262d1d4b155bf3d23f907862af7d9fde88fe8b'
    const bound = adopt({ ...legacyManaged, projectIdentity: original })
    const unbound = adopt(legacyManaged)
    settings.claudeProjectSeparationEnabled = false
    await expect(routes.configured()).resolves.toBe(false)
    await expect(routes.recipe(chat.location)).resolves.toBeUndefined()
    await expect(routes.recipe(personal)).resolves.toBeUndefined()
    await expect(routes.recipe(chat.location, unbound)).resolves.toBeUndefined()
    await expect(routes.recipe(chat.location, bound)).resolves.toEqual(own)
    await expect(routes.check()).resolves.toBeUndefined()
    settings.claudeProjectSeparationEnabled = true
    await expect(routes.configured()).resolves.toBe(true)
    await expect(routes.check()).rejects.toThrow('Restart')
    await expect(routes.recipe(personal)).resolves.toEqual(own)
    const keep = (record: typeof chat, verifiedProjectIdentity: string) =>
      applyAgentSessionOwnerProof(
        {
          ...record,
          lease: { ...record.lease, claimStatus: 'reserved', handoffStage: 'new-owner-proving' },
          launchedAccount: {
            fence: record.lease.runtimeFence,
            route: 'managed',
            accountId: 'my-managed-account',
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: signInHome }
          }
        },
        {
          sessionId: record.sessionId,
          fence: record.lease.runtimeFence,
          now: 31000,
          launchAccount: {
            kind: 'kept',
            verifiedProjectIdentity,
            accountAcquisitionGeneration: 'second'
          }
        },
        30000
      )
    await expect(routes.recipe(chat.location, bound)).resolves.toEqual(own)
    await expect(routes.recipe(chat.location, keep(bound, original))).resolves.toEqual(own)
    await expect(routes.check({ ...own!, home: personalRepo })).rejects.toThrow('could not match')
    const assertCurrent = await routes.check(own)
    expect(assertCurrent).not.toThrow()
    settings.claudeManagedAccounts.push({ ...settings.claudeManagedAccounts[0], id: 'duplicate' })
    await expect(routes.check(own)).rejects.toThrow('one local')
    expect(assertCurrent).toThrow('one local')
    settings.claudeManagedAccounts.pop()

    for (const organizationUuid of [null, 'replacement']) {
      const accounts = settings.claudeManagedAccounts
      resolveObservedClaudeFolderSummary(
        accounts[0],
        signInHome,
        {
          email: roles.personal.email,
          organizationUuid,
          organizationName: null
        },
        {
          accounts,
          names: undefined,
          saveSettings: (patch) => Object.assign(settings, patch),
          findAccount: (id) => settings.claudeManagedAccounts.find((account) => account.id === id),
          evictCache: () => {}
        }
      )
      expect(settings.claudeManagedAccounts[0].organizationUuid).toBe(organizationUuid)
      expect(assertCurrent).toThrow('one local')
    }
    roles.personal.orgId = 'replacement'
    await configure(workRoot)
    const replacement = await routes.recipe(personal)
    const recorded = await routes.recipe(chat.location, bound)
    expect(recorded).toEqual(own)
    await expect(routes.check(recorded)).rejects.toThrow('one local')
    await expect(routes.recipe(chat.location, unbound)).rejects.toThrow('could not match')
    expect(() => keep(unbound, replacement!.projectIdentity!)).toThrow('retained Claude')
    expect(() => keep(bound, replacement!.projectIdentity!)).toThrow('retained Claude')

    const acquired = withAcquiredAgentSessionAccount(chat, { generation: 'first', recipe: work! })
    const lease = {
      ...acquired.lease,
      runtimeFence: acquired.lease.runtimeFence + 1,
      claimStatus: 'released' as const,
      ownerProcess: null
    }
    const reopened = {
      ...acquired,
      lease,
      acquiredAccount: acquiredAccountAcrossLease(acquired, lease)
    }
    await expect(routes.recipe(chat.location, { ...acquired, lease })).rejects.toThrow('receipt')
    const stale = { ...adopt(legacyManaged), lease }
    await expect(routes.recipe(chat.location, stale)).rejects.toThrow('receipt')
    await rm(join(temp, 'claude-project-accounts.json'))
    await expect(routes.recipe(chat.location, stale)).resolves.toBeUndefined()
    await expect(protectsClaudeProject(stale)).resolves.toBe(false)
    await expect(routes.recipe(chat.location, { ...acquired, lease })).rejects.toThrow('receipt')
    await expect(protectsClaudeProject({ ...acquired, lease })).resolves.toBe(true)
    await expect(routes.recipe(chat.location, { ...stale, acquiredAccount: {} })).rejects.toThrow(
      'receipt'
    )
    await expect(routes.recipe(chat.location)).resolves.toBeUndefined()
    await expect(routes.recipe(chat.location, reopened)).resolves.toEqual(work)
    settings.activeClaudeManagedAccountId = 'my-managed-account'
    await configure(personalRepo)
    await expect(routes.recipe(chat.location)).resolves.toMatchObject({ route: 'managed' })
    await expect(routes.recipe(reopened.location, reopened)).resolves.toEqual(work)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

it.runIf(process.platform === 'darwin')(
  'recovers the same Mac process across interrupted owner proofs without a managed login',
  async () => {
    const temp = await mkdtemp(join(tmpdir(), 'orca-project-relay-'))
    const settings = getDefaultSettings(temp)
    const router = new ClaudeProfileRouter({
      dataRoot: temp,
      userHome: temp,
      getSettings: () => settings,
      env: {}
    })
    const routes = new ClaudeProjectAccounts(
      temp,
      {
        getBots: () => [],
        getUnreadableBots: () => [],
        getRepos: () => [],
        getSettings: () => settings,
        getFolderWorkspaces: () => [],
        getProjectGroups: () => []
      },
      router
    )
    const record = agentSessionRecordFixture()
    const recipe = {
      route: 'managed' as const,
      home: router.accountHome('missing'),
      accountId: 'missing',
      projectIdentity: 'a'.repeat(64)
    }
    const saved = withAcquiredAgentSessionAccount(record, { generation: 'first', recipe })
    const relay = {
      channel: fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH }).channel,
      daemonInstance: 'instance',
      info: {
        relayId: 'one',
        chatKey: record.sessionId,
        agent: 'claude-code',
        pid: process.pid,
        spawnedAtMs: 1,
        attached: false,
        exit: null,
        nextSeq: 1,
        ackedSeq: 0,
        pendingCount: 0
      }
    }
    const placed = (processStartTimeMs: number | null) => ({
      launchedAccount: {
        fence: 7,
        route: recipe.route,
        accountId: recipe.accountId,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: recipe.home }
      },
      ...saved,
      lastRunPlacement: {
        kind: 'relayed' as const,
        fence: record.lease.runtimeFence,
        relayId: relay.info.relayId,
        daemon: { instance: relay.daemonInstance, pid: 1, startedAtMs: 1 },
        agent: { ...record.lease.ownerProcess!, pid: process.pid, processStartTimeMs }
      }
    })
    const resume = (record: typeof saved) =>
      claudeProjectLaunch(record, keptClaudeAgentAccountHome(record)?.path)
    installClaudeProfileRouter(router, routes)
    rememberKeptProviderRelay(record.sessionId, relay)
    try {
      const start = await readProcessStartTimeMs(process.pid)
      expect(start).toBeGreaterThan(0)
      await expect(resume(placed(start! - 10000))).rejects.toThrow('retained Claude')
      await expect(resume(placed(null))).rejects.toThrow('retained Claude')
      const { sessionId } = saved
      const { daemon, agent } = placed(start).lastRunPlacement
      const commit = (prior: typeof saved, fence: number, relayId = 'one') => {
        const spawnToken = `reservation-${fence}`
        return commitAgentSessionProcessIdentity({
          record: withLease(prior, {
            ...prior.lease,
            runtimeFence: fence,
            claimStatus: 'reserved',
            handoffStage: 'new-owner-proving',
            ownerProcess: null,
            reservedSpawnToken: spawnToken
          }),
          sessionId,
          fence,
          now: 31000,
          process: { ...agent, spawnToken },
          placement: { kind: 'relayed', relayId, daemon }
        })
      }
      const prove = (record: typeof saved) =>
        applyAgentSessionOwnerProof(
          record,
          {
            sessionId,
            fence: record.lease.runtimeFence,
            now: 32000,
            launchAccount: {
              kind: 'kept',
              verifiedProjectIdentity: recipe.projectIdentity,
              accountAcquisitionGeneration: 'renewed'
            }
          },
          30000
        )
      const interrupted = commit(placed(start), 8)
      const restarted = commit(interrupted, 9)
      const retained = await resume(restarted)
      expect(retained.recipe).toEqual(recipe)
      await expect(retained.checks.checkProjectAccount?.()).rejects.toThrow('one local')
      await expect(resume(prove(commit(restarted, 10)))).resolves.toMatchObject({ recipe })
      const replacement = commit(restarted, 10, 'other')
      expect(() => prove(replacement)).toThrow('retained Claude')
      relay.info.relayId = 'other'
      await expect(resume(replacement)).rejects.toThrow('retained Claude')
    } finally {
      forgetKeptProviderRelay(record.sessionId, relay)
      installClaudeProfileRouter(undefined)
      await rm(temp, { recursive: true, force: true })
    }
  }
)
