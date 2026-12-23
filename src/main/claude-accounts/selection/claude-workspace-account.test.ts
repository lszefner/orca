import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareClaudeLaunchAccount } from '../../claude/structured/launch/claude-launch-account'
import { claudeWorkspacePtyEnv } from '../../ipc/pty/host-env/claude-workspace-env'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../profiles/routing/claude-profile-installed-router'
import { describeClaudeProfile } from '../profiles/claude-profile-paths'
import { composeWorktreeId } from '../../../shared/worktree/id'
import {
  assertClaudeWorkspaceCliAccount,
  assertClaudeWorkspaceInitialization
} from '../runtime-auth/claude-workspace-auth'
import { getPosixClaudeShellFunction } from '../../../shared/shell/launch/agents/claude-shell-function'
import { claudeWorkspaceIdentity } from './claude-workspace-account'

vi.mock('../../startup/shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({})
}))
vi.mock('../../codex-cli/command', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeCommandAsync: async () => join(fixtureRoot!, 'claude')
}))

let fixtureRoot: string | undefined
afterEach(() => {
  installClaudeProfileRouter(undefined)
  if (fixtureRoot) {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
})

function fixtureCli(root: string): string {
  const program = join(root, 'claude')
  writeFileSync(
    program,
    [
      '#!/bin/sh',
      'if [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then account=own; else account=${FIXTURE_SYSTEM_LOGIN:-company}; fi',
      'if [ "$1" = auth ]; then',
      '  printf \'{"authMethod":"%s","apiProvider":"firstParty","configDirectory":"%s","email":"%s@example.test","orgId":"%s","orgName":"%s"}\\n\' "${FIXTURE_AUTH_METHOD:-claude.ai}" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" "$account" "$account" "$account"',
      'else',
      '  printf \'%s\\n\' "$account"',
      'fi'
    ].join('\n'),
    { mode: 0o700 }
  )
  return program
}

function writeLogin(dir: string, id: string): void {
  writeFileSync(
    join(dir, '.claude.json'),
    JSON.stringify({
      oauthAccount: {
        emailAddress: `${id}@example.test`,
        organizationUuid: id,
        organizationName: id
      }
    })
  )
}

it.runIf(process.platform !== 'win32')(
  'keeps verified System Default and managed attempts distinct across host switches and terminal resume',
  async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-claude-workspace-')))
    fixtureRoot = root
    const program = fixtureCli(root)
    const dataRoot = join(root, 'orca')
    const workRoot = join(root, 'Opereit')
    const registeredWorkRoot = join(root, 'work-alias')
    const personalRoot = join(root, 'Opereit-personal')
    mkdirSync(join(workRoot, 'project'), { recursive: true })
    mkdirSync(personalRoot)
    mkdirSync(join(root, '.claude'))
    symlinkSync(join(workRoot, 'project'), registeredWorkRoot, 'junction')
    writeLogin(root, 'company')
    const profile = describeClaudeProfile(dataRoot, 'own', {
      executionHostId: 'local',
      runtime: 'host'
    })
    mkdirSync(profile.home, { recursive: true })
    writeLogin(profile.home, 'own')
    let selected: string | null = 'own'
    const router = new ClaudeProfileRouter({
      dataRoot,
      env: {},
      userHome: root,
      getSettings: () => ({
        claudeManagedAccounts: [
          {
            id: 'own',
            email: 'own@example.test',
            organizationUuid: 'own',
            managedAuthPath: profile.home,
            managedAuthRuntime: 'host',
            authMethod: 'subscription-oauth',
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          }
        ],
        activeClaudeManagedAccountId: selected,
        claudeWorkspaceAccountRouting: {
          root: workRoot,
          workAccountId: 'system',
          personalAccountId: 'own',
          workIdentity: claudeWorkspaceIdentity('company@example.test', 'company'),
          personalIdentity: claudeWorkspaceIdentity('own@example.test', 'own')
        },
        disabledTuiAgents: [],
        agentStatusHooksEnabled: false
      }),
      workspaceStore: {
        getRepos: () =>
          ['work-repo', 'personal-repo'].map((id) => ({
            id,
            path: id === 'work-repo' ? registeredWorkRoot : personalRoot,
            displayName: id,
            badgeColor: '',
            addedAt: 1
          })),
        getFolderWorkspaces: () => [],
        getProjectGroups: () => [],
        getProjectHostSetups: () => []
      },
      runSetup: async () => ({ outcome: 'prepared', surfaces: {}, warnings: [] })
    })
    installClaudeProfileRouter(router)
    const worktree = composeWorktreeId('work-repo', join(root, 'child-outside-work-root'))
    const personalTree = composeWorktreeId('personal-repo', personalRoot)
    const work = router.workspaceAccountForSession(worktree)!
    const own = router.workspaceAccountForSession(personalTree)!
    const env = { HOME: root, PATH: `${root}:/usr/bin:/bin`, CLAUDE_CONFIG_DIR: profile.home }
    const startup = {
      workspaceId: personalTree,
      cwd: personalRoot,
      env,
      cli: true
    }
    const workEnv = { ...env }
    const launches = Promise.all([
      prepareClaudeLaunchAccount(router, workEnv, root, work),
      claudeWorkspacePtyEnv(startup),
      prepareClaudeLaunchAccount(router, {}, root, own)
    ])
    selected = null
    const [workChat, ownTerminal, ownChat] = await launches
    expect(workChat).toMatchObject({
      route: 'system',
      home: join(root, '.claude'),
      configDir: null
    })
    expect(workEnv.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(ownChat).toMatchObject({ route: 'managed', accountId: 'own', home: profile.home })
    expect(ownTerminal?.env.CLAUDE_CONFIG_DIR).toBe(profile.home)

    const resume = { key: 'session_id' as const, id: 'fixture' }
    const saved = {
      paneKey: 'fixture',
      worktreeId: personalTree,
      agent: 'claude' as const,
      providerSession: resume,
      prompt: '',
      state: 'done' as const,
      capturedAt: 0,
      updatedAt: 0,
      launchConfig: ownTerminal?.launchConfig
    }
    const resumedTerminal = await claudeWorkspacePtyEnv({ ...startup, resume, saved })
    expect(resumedTerminal?.env.CLAUDE_CONFIG_DIR).toBe(profile.home)
    await expect(
      claudeWorkspacePtyEnv({ ...startup, workspaceId: worktree, resume, saved })
    ).rejects.toThrow('no matching verified')
    await expect(
      claudeWorkspacePtyEnv({ ...startup, env: { ...env, ANTHROPIC_API_KEY: 'synthetic' } })
    ).rejects.toThrow('conflicting Claude authentication')
    const startupIdentity = await assertClaudeWorkspaceCliAccount(program, root, env, work)
    expect(() =>
      assertClaudeWorkspaceInitialization(
        {
          account: {
            apiProvider: 'firstParty',
            email: 'company@example.test',
            organization: 'company'
          }
        },
        startupIdentity
      )
    ).not.toThrow()
    expect(() =>
      assertClaudeWorkspaceInitialization(
        { account: { apiProvider: 'firstParty', email: 'own@example.test', organization: 'own' } },
        startupIdentity
      )
    ).toThrow('different or unverifiable')
    await expect(
      assertClaudeWorkspaceCliAccount(
        program,
        root,
        { ...env, FIXTURE_AUTH_METHOD: 'api_key' },
        work
      )
    ).rejects.toThrow('could not verify the assigned subscription')

    const workTerminal = await claudeWorkspacePtyEnv({ ...startup, workspaceId: worktree })
    const runShell = (command: string, launchEnv: NodeJS.ProcessEnv | undefined) =>
      spawnSync(
        '/bin/bash',
        ['--noprofile', '--norc', '-c', getPosixClaudeShellFunction() + '\n' + command],
        {
          cwd: root,
          env: launchEnv,
          encoding: 'utf8'
        }
      )
    expect(runShell('claude', workTerminal?.env).stdout.trim()).toBe('company')
    expect(runShell('claude --resume fixture', resumedTerminal?.env).stdout.trim()).toBe('own')
    const crossed = runShell('claude --resume other', resumedTerminal?.env)
    expect(crossed.status).toBe(1)
    expect(crossed.stdout).toBe('')
    const changed = runShell('claude', { ...workTerminal?.env, FIXTURE_SYSTEM_LOGIN: 'other' })
    expect(changed.status).toBe(1)
    expect(changed.stdout).toBe('')
    writeLogin(root, 'different')
    expect(() => router.workspaceAccountForSession(worktree, work)).toThrow(
      'project account changed'
    )
  }
)
