import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { EMULATOR_INPUT_REPAIR_CAPABILITY } from '../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import {
  EmulatorInputRepairDialog,
  type EmulatorInputRepairTarget
} from './input/EmulatorInputRepairDialog'
import { emulatorOpeningMessage } from './session/emulator-opening-message'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { EmulatorPaneToolbar } from './devices/emulator-pane-toolbar'
import { EmulatorDeviceFrame } from './frame/emulator-device-frame'
import { MobileEmulatorAgentSetupGuideLayer } from './agent-setup/MobileEmulatorAgentSetupGuideLayer'
import { useEmulatorPaneSession } from './session/use-emulator-pane-session'
import { scrcpyDeviceIdFromStreamUrl } from './streaming/emulator-scrcpy-stream-url'
import { useEmulatorInputCheck } from './input/use-emulator-input-check'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

type EmulatorPaneProps = {
  tab?: Tab
  worktreeId: string
  /** When false, pane was pre-mounted for split safety and should not auto-attach until active. */
  isActive?: boolean
}

export default function EmulatorPane({ tab, worktreeId, isActive = true }: EmulatorPaneProps) {
  const t = useTranslate()
  useUiLanguageRevision()
  const {
    devices,
    selectedUdid,
    setSelectedUdid,
    loading,
    error,
    selectionRequired,
    attach,
    markStreamLost,
    shutdown,
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    displayName,
    deviceId,
    previewUrl,
    wsUrl,
    streamKey,
    isLive,
    visualOrientation
  } = useEmulatorPaneSession({
    worktreeId,
    tabId: tab?.id,
    autoAttachOnMount: isActive
  })
  const { inputError, checkOnInteraction, recheckInput } = useEmulatorInputCheck(
    worktreeId,
    isLive ? (previewUrl ?? null) : null,
    streamKey
  )
  const visibleError = error ?? inputError
  const [repairAvailable, setRepairAvailable] = useState(false)
  const [repairTarget, setRepairTarget] = useState<EmulatorInputRepairTarget | null>(null)
  const [repairBusy, setRepairBusy] = useState(false)
  const [repairMessage, setRepairMessage] = useState<string | null>(null)
  const busyRef = useRef(false)
  const currentTarget = useRef({ deviceId, previewUrl })
  currentTarget.current = { deviceId, previewUrl }

  useEffect(() => {
    let current = true
    void ensureLocalRuntimeCapabilities()
      .then((capabilities) => {
        if (current) {
          setRepairAvailable(capabilities?.includes(EMULATOR_INPUT_REPAIR_CAPABILITY) ?? false)
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [])

  const prepareRepair = async () => {
    if (busyRef.current || !deviceId || !previewUrl) {
      return
    }
    busyRef.current = true
    setRepairBusy(true)
    setRepairMessage(null)
    try {
      const { token } = await callRuntimeRpc<{ token: string }>(
        { kind: 'local' },
        'emulator.prepareInputRepair',
        {
          worktree: worktreeId,
          deviceUdid: deviceId,
          streamUrl: previewUrl
        }
      )
      if (
        currentTarget.current.deviceId !== deviceId ||
        currentTarget.current.previewUrl !== previewUrl
      ) {
        throw new Error(
          t(
            'components.emulator.inputRepair.changed',
            'The simulator changed. Reopen the repair prompt.'
          )
        )
      }
      setRepairTarget({ deviceUdid: deviceId, displayName, token })
    } catch (failure) {
      setRepairMessage(
        failure instanceof Error
          ? failure.message
          : t('components.emulator.inputRepair.prepareFailed', 'Could not prepare input repair.')
      )
    } finally {
      busyRef.current = false
      setRepairBusy(false)
    }
  }

  const confirmRepair = async (target: EmulatorInputRepairTarget) => {
    if (busyRef.current) {
      return
    }
    busyRef.current = true
    setRepairBusy(true)
    setRepairTarget(null)
    setRepairMessage(null)
    try {
      const result = await callRuntimeRpc<{
        status: 'clear' | 'reconnected' | 'blocked' | 'unknown' | 'failed'
        message?: string
      }>(
        { kind: 'local' },
        'emulator.repairInput',
        { worktree: worktreeId, token: target.token },
        { timeoutMs: 60_000 }
      )
      if (result.status !== 'failed') {
        void recheckInput()
      }
      setRepairMessage(
        result.status === 'failed'
          ? (result.message ??
              t(
                'components.emulator.inputRepair.failed',
                'Input repair failed. Connect again to restart its helper.'
              ))
          : result.status === 'clear'
            ? t(
                'components.emulator.inputRepair.alreadyClear',
                'Device Hub is no longer blocking input. No repair was needed.'
              )
            : result.status === 'reconnected'
              ? t(
                  'components.emulator.inputRepair.reconnected',
                  'The helper reconnected. Try tapping and typing in the simulator.'
                )
              : result.status === 'blocked'
                ? t(
                    'components.emulator.inputRepair.blocked',
                    'Device Hub is still blocking input. Quit Device Hub and attach the simulator again.'
                  )
                : t(
                    'components.emulator.inputRepair.unknown',
                    'The helper reconnected, but input could not be checked. Try tapping and typing, or quit Device Hub and attach again.'
                  )
      )
    } catch (failure) {
      setRepairMessage(
        failure instanceof Error
          ? failure.message
          : t(
              'components.emulator.inputRepair.failed',
              'Input repair failed. Quit Device Hub and attach the simulator again.'
            )
      )
    } finally {
      busyRef.current = false
      setRepairBusy(false)
    }
  }

  return (
    <div
      data-emulator-pane
      className="flex h-full min-h-0 flex-col bg-background text-sm text-foreground"
    >
      <EmulatorPaneToolbar
        displayName={displayName}
        isLive={isLive}
        loading={loading}
        devices={devices}
        selectedUdid={selectedUdid}
        onSelectDevice={(udid) => {
          setSelectedUdid(udid)
          void attach(udid)
        }}
        onAttach={() => void attach(selectedUdid ?? undefined)}
        onShutdown={() => void shutdown(selectedUdid ?? undefined)}
        onHome={() => void sendButton('home')}
        onRotate={() => void sendRotate()}
      />

      {selectionRequired && (
        <p role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {emulatorOpeningMessage(selectionRequired, t)}
        </p>
      )}
      {visibleError ? (
        <div className="border-b border-border bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <span>{visibleError}</span>
          {inputError && !error && repairAvailable && deviceId && previewUrl ? (
            <Button
              variant="link"
              size="sm"
              disabled={repairBusy}
              onClick={() => void prepareRepair()}
            >
              {repairBusy
                ? t('components.emulator.inputRepair.working', 'Repairing input…')
                : t('components.emulator.inputRepair.action', 'Repair input')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {repairBusy ? (
        <p role="status" className="border-b border-border px-3 py-2 text-xs">
          {t('components.emulator.inputRepair.progress', 'Working on simulator input…')}
        </p>
      ) : null}
      {repairMessage ? (
        <p role="status" className="border-b border-border px-3 py-2 text-xs">
          {repairMessage}
        </p>
      ) : null}
      <EmulatorInputRepairDialog
        target={repairTarget}
        onCancel={() => setRepairTarget(null)}
        onConfirm={(target) => void confirmRepair(target)}
      />

      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted px-3 py-6"
        onPointerDownCapture={checkOnInteraction}
        onWheelCapture={checkOnInteraction}
        onKeyDownCapture={checkOnInteraction}
        onPasteCapture={checkOnInteraction}
      >
        <MobileEmulatorAgentSetupGuideLayer isActive={isActive}>
          {!isLive && !loading ? (
            <p className="mb-4 text-center text-xs text-muted-foreground">
              {t('auto.components.emulator.pane.EmulatorPane.59b08fa031', 'No emulator connected')}
            </p>
          ) : null}
          <EmulatorDeviceFrame
            deviceId={deviceId}
            previewUrl={previewUrl}
            wsUrl={wsUrl}
            streamKey={streamKey}
            deviceName={displayName}
            loading={loading}
            isLive={isLive}
            visualOrientation={visualOrientation}
            isActive={isActive}
            onTap={(x, y) => void sendTap(x, y)}
            onGesture={(points) => void sendGesture(points)}
            onStreamLost={scrcpyDeviceIdFromStreamUrl(previewUrl) ? markStreamLost : undefined}
          />
        </MobileEmulatorAgentSetupGuideLayer>
      </div>
    </div>
  )
}
