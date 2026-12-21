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
import { ClaudeProjectAccounts, protectsClaudeProject } from './claude-project-accounts'
import { ClaudeProfileRouter } from './claude-profile-router'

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
    const routes = new ClaudeProjectAccounts(
      temp,
      {
        getRepos: () => repos,
        getSettings: () => settings,
        getFolderWorkspaces: () => [],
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

    const { projectIdentity: _work, ...legacySystem } = work!
    const { projectIdentity: _personal, ...legacyManaged } = own!
    const adopt = (recipe: typeof legacySystem, location = chat.location) =>
      withAcquiredAgentSessionAccount({ ...chat, location }, { generation: 'legacy', recipe })
    roles.work.email = 'replacement@example.test'
    await configure(workRoot)
    await expect(routes.recipe(personal, adopt(legacySystem, personal))).rejects.toThrow(
      'could not match'
    )
    await expect(routes.recipe(chat.location, adopt(legacyManaged))).resolves.toEqual(own)
    await expect(
      routes.recipe(chat.location, adopt({ ...legacyManaged, home: personalRepo }))
    ).rejects.toThrow('could not match')

    await expect(
      routes.recipe(
        personal,
        adopt({ ...legacySystem, route: 'system', configDir: personalRepo }, personal)
      )
    ).rejects.toThrow('could not match')
    settings.claudeManagedAccounts.push({ ...settings.claudeManagedAccounts[0], id: 'duplicate' })
    await expect(routes.recipe(chat.location, adopt(legacyManaged))).rejects.toThrow('one local')
    await expect(routes.check(own)).rejects.toThrow('one local')
    settings.claudeManagedAccounts.pop()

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
