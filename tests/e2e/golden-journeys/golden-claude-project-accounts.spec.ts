import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { quotePosixShell } from '../../../src/shared/shell/launch/shell-argument-quoting'

test.skip(process.platform === 'win32', 'The Claude account smoke uses the POSIX CLI shim')

test('Claude keeps a bound queued retry and routes fresh chats and workers by project', async ({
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
  const personalProject = join(dataRoot, 'tilo-fixture')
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
  async function submit(prompt: string): Promise<void> {
    await chat.getByRole('textbox').fill(prompt)
    await chat.getByRole('button', { name: 'Send', exact: true }).click()
  }
  async function expectReplies(profile: string, replies: number): Promise<void> {
    await expect(chat.getByText(`Reply from ${profile} profile.`)).toHaveCount(replies, {
      timeout: 30_000
    })
  }
  async function send(prompt: string, profile: string, replies: number): Promise<void> {
    await submit(prompt)
    await expectReplies(profile, replies)
  }
  async function selectDesktopAccount(id: string | null): Promise<void> {
    await page.evaluate(async (host) => {
      await window.api.settings.set({
        activeClaudeManagedAccountId: host,
        activeClaudeManagedAccountIdsByRuntime: { host, wsl: {} }
      })
    }, id)
  }
  const routingLog = log.replace(/\.jsonl$/, '-routing.jsonl')
  const turns = (): { prompt: string; workspaceProfile: string; sessionId: string }[] =>
    readFileSync(routingLog, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  const launches = (): {
    args: string[]
    pid: number
    workspaceProfile: string
    configDir: string | null
  }[] =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((entry) => Array.isArray(entry.args))

  writeFileSync(
    join(dataRoot, 'claude-project-accounts.json'),
    JSON.stringify({
      root: seededRepoPath,
      work: { source: 'system', email: 'work@example.test', orgId: 'work' },
      personal: { source: 'managed', email: 'personal@example.test', orgId: 'personal' }
    })
  )
  await selectDesktopAccount('personal')
  await activate(personal!)
  await start()
  await send('Synthetic legacy turn', 'personal', 1)
  const legacySession = turns().find((turn) => turn.prompt === 'Synthetic legacy turn')!.sessionId
  const recordId = (db: DatabaseSync) =>
    db
      .prepare('SELECT session_id FROM agent_session_records WHERE adopted_native_id=?')
      .get(legacySession)?.session_id
  function readJournal<T>(read: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(join(dataRoot, 'agent-session-domain.db'), { readOnly: true })
    try {
      return read(db)
    } finally {
      db.close()
    }
  }
  const legacyProcess = launches().find((launch) =>
    launch.args.includes(`--session-id=${legacySession}`)
  )
  expect(legacyProcess?.workspaceProfile).toBe('personal')
  await expect.poll(() => readJournal(recordId)).toBeTruthy()
  const legacyChatId = readJournal(recordId)
  if (typeof legacyChatId !== 'string') {
    throw new Error('Legacy Claude chat record disappeared')
  }
  process.kill(legacyProcess!.pid)
  await expect
    .poll(() =>
      readJournal(
        (db) =>
          db
            .prepare(
              "SELECT json_extract(record_json,'$.lease.claimStatus') AS status FROM agent_session_records WHERE session_id=?"
            )
            .get(legacyChatId)?.status
      )
    )
    .toBe('released')
  await selectDesktopAccount(null)
  await page.screenshot({ path: testInfo.outputPath('claude-before-retry.png') })
  const settingsDir = join(personalProject, '.claude')
  mkdirSync(settingsDir, { recursive: true })
  const override = join(settingsDir, 'settings.json')
  const writeOverride = () =>
    writeFileSync(override, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'synthetic-override' } }))
  async function retryAfterOverride(
    prompt: string,
    replies: number,
    sessionId: string
  ): Promise<void> {
    writeOverride()
    await submit(prompt)
    const retry = chat.getByRole('button', { name: 'Retry', exact: true })
    await expect(retry).toBeVisible()
    const attempts = () => turns().filter((turn) => turn.prompt.includes(prompt))
    expect(attempts()).toEqual([])
    rmSync(override)
    await retry.click()
    await expectReplies('personal', replies)
    expect(attempts()).toEqual([{ prompt, workspaceProfile: 'personal', sessionId }])
  }
  await retryAfterOverride('Synthetic queued legacy follow-up', 2, legacySession)
  expect(
    launches().some(
      (launch) =>
        launch.workspaceProfile === 'personal' && launch.args.includes(`--resume=${legacySession}`)
    )
  ).toBe(true)
  await send('Synthetic cold-resumed chat follow-up', 'personal', 3)
  await page.screenshot({ path: testInfo.outputPath('claude-after-queued-retry.png') })

  async function sendWorker(profile: 'work' | 'personal', replies: number): Promise<void> {
    const prompt = `Synthetic ${profile} worker account probe`
    await send(
      `run: "$ORCA_CLI_COMMAND" orchestration worker-start --spec "${prompt}" --worktree current --agent claude --json`,
      profile,
      replies
    )
    await expect
      .poll(
        () => [
          ...new Set(
            turns()
              .filter((entry) => entry.prompt.includes(prompt) && !entry.prompt.startsWith('run:'))
              .map((entry) => entry.workspaceProfile)
          )
        ],
        { timeout: 30_000 }
      )
      .toEqual([profile])
  }

  await activate(worktree)
  await start()
  await submit('Synthetic work prompt')
  await activate(personal!)
  await start()
  await send('Synthetic personal prompt', 'personal', 1)
  await selectDesktopAccount('personal')
  await activate(worktree)
  await expectReplies('work', 1)
  await sendWorker('work', 2)
  await activate(personal!)
  await send('Synthetic personal follow-up', 'personal', 2)
  const personalSession = turns().find(
    (turn) => turn.prompt === 'Synthetic personal prompt'
  )!.sessionId
  const prompt = 'Synthetic prompt for the replaced auth configuration'
  writeOverride()
  await submit(prompt)
  await expect(
    chat.getByRole('alert').filter({ hasText: 'Check Claude settings' }).first()
  ).toBeVisible()
  expect(turns().filter((t) => t.prompt.includes(prompt))).toEqual([])
  rmSync(override)
  await send(prompt, 'personal', 3)
  expect(turns().filter((t) => t.prompt.includes(prompt))).toEqual([
    { prompt, workspaceProfile: 'personal', sessionId: personalSession }
  ])
  await sendWorker('personal', 4)
  expect(existsSync(log.replace(/\.jsonl$/, '-background.jsonl'))).toBe(false)
  for (const launch of launches().filter((entry) => entry.args.includes('stream-json'))) {
    expect(launch.configDir).toBe(launch.workspaceProfile === 'personal' ? personalHome : null)
  }
  await page.screenshot({ path: testInfo.outputPath('claude-account-routing.png') })
})
