import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { quotePosixShell } from '../../../src/shared/shell/launch/shell-argument-quoting'

test.skip(process.platform === 'win32', 'The Claude account smoke uses the POSIX CLI shim')

test('Claude chat and a chat-mode worker inherit the registered project account', async ({
  orcaPage: page,
  electronApp,
  seededRepoPath
}, testInfo) => {
  const { home, dataRoot } = await electronApp.evaluate(({ app }) => ({
    home: app.getPath('home'),
    dataRoot: app.getPath('userData')
  }))
  await page.setViewportSize({ width: 1280, height: 800 })
  const personalHome = join(dataRoot, 'claude-profiles', 'personal', 'home')
  const personalProject = join(dataRoot, 'personal-project')
  const bin = join(dataRoot, 'stub-bin')
  for (const dir of [personalHome, personalProject, bin]) {
    mkdirSync(dir, { recursive: true })
  }
  for (const [dir, name] of [
    [home, 'work'],
    [personalHome, 'personal']
  ]) {
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({
        hasCompletedOnboarding: true,
        oauthAccount: {
          emailAddress: `${name}@example.test`,
          organizationUuid: name,
          organizationName: name
        }
      })
    )
  }
  const script = join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-claude-stub.cjs')
  const log = testInfo.outputPath('claude-fixture-launches.jsonl')
  writeFileSync(
    join(bin, 'claude'),
    [
      '#!/bin/sh',
      'export ORCA_E2E_CLAUDE_ACCOUNT_ROUTING_FIXTURE=1',
      `exec ${quotePosixShell(process.execPath)} ${quotePosixShell(script)} ${quotePosixShell(log)} "$@"`
    ].join('\n'),
    { mode: 0o700 }
  )
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  const child = await page.evaluate(() => {
    const state = window.__store?.getState()
    return state?.repos
      .flatMap((repo) => state.worktreesByRepo[repo.id] ?? [])
      .find((worktree) => worktree.path.includes('/orca-e2e-worktree-'))
  })
  expect(child?.id).toBeTruthy()
  expect(child?.path.startsWith(`${seededRepoPath}/`)).toBe(false)
  const worktree = child!.id
  await page.evaluate(
    async ({ personalHome, path }) => {
      const now = Date.now()
      await window.__store?.getState().updateSettingsOrThrow({
        claudeManagedAccounts: [
          {
            id: 'personal',
            email: 'personal@example.test',
            organizationUuid: 'personal',
            managedAuthPath: personalHome,
            managedAuthRuntime: 'host',
            authMethod: 'subscription-oauth',
            createdAt: now,
            updatedAt: now,
            lastAuthenticatedAt: now
          }
        ],
        nativeChatProviders: { claude: true, codex: true },
        defaultTuiAgent: 'claude',
        claudeCodeThemeSyncOffer: 'settled',
        agentDefaultEnv: { claude: { PATH: path } }
      })
    },
    { personalHome, path: `${bin}${delimiter}${process.env.PATH ?? ''}` }
  )
  writeFileSync(
    join(dataRoot, 'claude-project-accounts.json'),
    JSON.stringify({
      root: seededRepoPath,
      work: { source: 'system', email: 'work@example.test', orgId: 'work' },
      personal: { source: 'managed', email: 'personal@example.test', orgId: 'personal' }
    })
  )
  const personal = await page.evaluate(async (path) => {
    const result = await window.api.repos.add({ path, kind: 'folder' })
    if ('error' in result) {
      throw new Error(result.error)
    }
    const state = window.__store?.getState()
    await state?.fetchRepos({ runtimeEnvironmentId: null, throwOnError: true })
    await state?.fetchWorktrees(result.repo.id)
    return window.__store?.getState().worktreesByRepo[result.repo.id]?.[0]?.id
  }, personalProject)
  expect(personal).toBeTruthy()
  async function activate(id: string): Promise<void> {
    await page.evaluate((id) => window.__store?.getState().setActiveWorktree(id), id)
  }
  async function start(): Promise<void> {
    await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
    await page.getByText('Claude', { exact: true }).first().click()
    await expect(page.locator('[data-native-chat-root="true"]')).toBeVisible()
  }
  const chat = page.locator('[data-native-chat-root="true"]')
  async function send(prompt: string, profile: string, replies: number): Promise<void> {
    await chat.getByRole('textbox').fill(prompt)
    await chat.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(chat.getByText(`Reply from ${profile} profile.`)).toHaveCount(replies, {
      timeout: 30_000
    })
  }
  await activate(worktree)
  await start()
  await send('Synthetic work prompt', 'work', 1)
  await activate(personal!)
  await start()
  await send('Synthetic personal prompt', 'personal', 1)
  await page.evaluate(async () => {
    await window.api.settings.set({
      activeClaudeManagedAccountId: 'personal',
      activeClaudeManagedAccountIdsByRuntime: { host: 'personal', wsl: {} }
    })
  })
  await activate(worktree)
  await send(
    'run: "$ORCA_CLI_COMMAND" orchestration worker-start --spec "Synthetic worker account probe" --worktree current --agent claude --json',
    'work',
    2
  )
  const routingLog = log.replace(/\.jsonl$/, '-routing.jsonl')
  await expect
    .poll(
      () => [
        ...new Set(
          readFileSync(routingLog, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
            .filter(
              (entry) =>
                entry.prompt.includes('Synthetic worker account probe') &&
                !entry.prompt.startsWith('run:')
            )
            .map((entry) => entry.workspaceProfile)
        )
      ],
      { timeout: 30_000 }
    )
    .toEqual(['work'])
  await activate(personal!)
  await send('Synthetic personal follow-up', 'personal', 2)

  const settingsDir = join(personalProject, '.claude')
  mkdirSync(settingsDir)
  writeFileSync(
    join(settingsDir, 'settings.json'),
    JSON.stringify({ env: { ANTHROPIC_API_KEY: 'synthetic-override' } })
  )
  const blocked = 'Synthetic prompt for the replaced auth configuration'
  await chat.getByRole('textbox').fill(blocked)
  await chat.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(chat.getByText(/Check Claude settings for an API key helper/).first()).toBeVisible()
  expect(readFileSync(routingLog, 'utf8')).not.toContain(blocked)
  await page.screenshot({ path: testInfo.outputPath('claude-account-routing.png') })
})
