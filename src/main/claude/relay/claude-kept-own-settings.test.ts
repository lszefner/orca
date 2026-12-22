import { ProviderRelayKeptState } from '../../daemon/provider-relay/provider-relay-kept-state'
import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import { claudeStructuredPermissionOptions } from '../structured/launch/claude-structured-permission-options'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import {
  CLAUDE_RELAY_KEEP,
  claudeKeptLaunchOutgrown,
  claudeLaunchToolsKey,
  claudeRelayKeepFor,
  feedClaudeKeptModeLines
} from './claude-relay-kept-mode'
import { requiresAcquisition } from './claude-kept-permission'

const LAUNCHES: AgentChatPermissionChoice[] = ['own', 'ask', 'accept-edits', 'auto', 'full-access']
const MODES = ['default', 'acceptEdits', 'auto', 'bypassPermissions', 'plan']

/** The CLI arguments a launch choice puts on Claude's command line (the SDK's flag forms). */
function launchArgs(choice: AgentChatPermissionChoice): string[] {
  const options = claudeStructuredPermissionOptions(choice)
  const extra = Object.keys(options.extraArgs ?? {}).map((flag) => `--${flag}`)
  return options.permissionMode ? [...extra, `--permission-mode=${options.permissionMode}`] : extra
}

/** A reattach of an agent launched with `choice` whose settings default is `settings`, after the
 *  mode reports `reports`, as the daemon hands it back. */
function reattach(
  choice: AgentChatPermissionChoice,
  settings: string,
  reports: string[],
  apiKeySource?: string,
  replacement?: string
) {
  const launched = claudeStructuredPermissionOptions(choice).permissionMode
  const init =
    choice === 'own' ? settings : choice === 'full-access' ? 'bypassPermissions' : launched
  const lines = [
    JSON.stringify({
      type: 'system',
      subtype: 'init',
      permissionMode: init,
      session_id: 's',
      apiKeySource
    }),
    ...(replacement ? [replacement] : []),
    ...reports.map((mode) =>
      JSON.stringify({ type: 'system', subtype: 'status', status: null, permissionMode: mode })
    )
  ]
  const daemon = new ProviderRelayKeptState()
  daemon.configure(claudeRelayKeepFor(launchArgs(choice)))
  daemon.sendOnAttach = true
  lines.forEach((line, index) => daemon.observeAgentLine({ seq: index + 1, line }))
  const { records } = daemon.snapshot()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader uses only attachResult and kept
  const child = {
    attachResult: daemon.attachDetails(lines.length),
    kept: { lines: new Map(records.map(({ seq, line }) => [seq, line])), drop: () => {} }
  } as unknown as RelayedProviderChild
  const mode = feedClaudeKeptModeLines(child, undefined)
  return { mode, current: reports.at(-1) ?? init }
}

function sequences(length: number): string[][] {
  return length === 0
    ? [[]]
    : sequences(length - 1).flatMap((head) => MODES.map((m) => [...head, m]))
}

describe('a kept Claude agent and "your Claude settings"', () => {
  it('distinguishes a retained clean root init from a lost or superseded one', () => {
    const auth = (source: string, replacement?: string) =>
      reattach('own', 'default', ['plan'], source, replacement).mode.rootAuth
    expect(auth('none')).toEqual({ sessionId: 's', externalApiKey: false })
    expect(auth('apiKeyHelper')).toEqual({ sessionId: 's', externalApiKey: true })
    const init = { type: 'system', subtype: 'init', session_id: 's' }
    expect(
      auth(
        'none',
        JSON.stringify({ ...init, apiKeySource: 'apiKeyHelper', pad: 'x'.repeat(1048576) })
      )
    ).toBeUndefined()
    expect(
      auth(
        'apiKeyHelper',
        JSON.stringify({ ...init, apiKeySource: 'none', parent_tool_use_id: 'child' })
      )
    ).toBeUndefined()
  })

  it('keeps the agent only when it runs the mode its own settings gave it, else owes a fresh one', () => {
    for (const choice of LAUNCHES) {
      for (const settings of ['default', 'acceptEdits', 'bypassPermissions']) {
        for (const reports of [0, 1, 2].flatMap(sequences)) {
          for (const permissionPick of [undefined, 1]) {
            const { mode, current } = reattach(choice, settings, reports)
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields
            const session = {
              connection: { kept: { ownSettings: mode.ownSettings } },
              permissionPick
            } as unknown as ClaudeSession
            const owed = requiresAcquisition(new Map([['s', session]]))('s', 'own')
            const matches = choice === 'own' && permissionPick === undefined && current === settings
            expect(
              owed === true,
              `${choice} ${settings} [${reports.join(',')}] ${String(permissionPick)}`
            ).toBe(!matches)
          }
        }
      }
    }
  })
})

describe("a kept Claude agent an earlier build let read every chat's attachments (#53896)", () => {
  it('is replaced only once idle with its replay acked, and its replacement stays', async () => {
    const toolsKey = await claudeLaunchToolsKey(undefined)
    let acked = false
    const outgrown = (launchNote: string | undefined) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields
      const child = {
        attachResult: { launchNote },
        replayAcked: () => acked,
        settle: async () => {
          acked = true
        }
      } as unknown as RelayedProviderChild
      return claudeKeptLaunchOutgrown(child, {})
    }

    const earlier = await outgrown(`own-settings tools=${toolsKey} task-stops`)
    expect(await earlier(false, async () => true)).toBe(false)
    expect(acked).toBe(false)
    expect(await earlier(false, async () => false)).toBe(true)
    expect(acked).toBe(true)

    const replacement = await outgrown(claudeRelayKeepFor([], toolsKey, true).note)
    expect(await replacement(false, async () => false)).toBeUndefined()
  })
})
