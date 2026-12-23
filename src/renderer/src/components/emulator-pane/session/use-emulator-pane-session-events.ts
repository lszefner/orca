import { useEffect } from 'react'
import type { EmulatorPaneSession, SimulatorDeviceRow } from './emulator-pane-types'

export const EMULATOR_LOCAL_SHUTDOWN_EVENT = 'orca:emulator-shutdown'

type UseEmulatorPaneSessionEventsArgs = {
  sessionRefs: {
    liveStreamRef: React.RefObject<string | undefined>
    liveTargetRef: React.RefObject<string | null>
  }
  applySession: (info: EmulatorPaneSession['info'], attached?: boolean) => void
  refreshDevices: (bootedTarget?: string | null) => Promise<SimulatorDeviceRow[]>
  clearSessionAfterShutdown: (deviceTarget?: string | null) => void
  recovery: {
    worktreeId: string
    setSession: React.Dispatch<React.SetStateAction<EmulatorPaneSession | null>>
    setError: (message: string | null) => void
    suppressAutoAttachRef: React.RefObject<boolean>
  }
}

export function useEmulatorPaneSessionEvents({
  sessionRefs: { liveStreamRef, liveTargetRef },
  applySession,
  refreshDevices,
  clearSessionAfterShutdown,
  recovery: { worktreeId, setSession, setError, suppressAutoAttachRef }
}: UseEmulatorPaneSessionEventsArgs): void {
  useEffect(() => {
    const onAuto = (ev: Event): void => {
      const detail = (ev as CustomEvent).detail as {
        worktreeId?: string
        previousStreamUrl?: string
        repairError?: string
        info?: EmulatorPaneSession['info']
      }
      if (detail?.worktreeId && detail.worktreeId !== worktreeId) {
        return
      }
      if (
        detail?.previousStreamUrl &&
        detail.previousStreamUrl !== liveStreamRef.current &&
        (liveStreamRef.current !== undefined || liveTargetRef.current !== detail.info?.deviceUdid)
      ) {
        return
      }
      if (!detail?.info?.streamUrl && !detail?.info?.wsUrl) {
        return
      }
      if (detail.repairError) {
        setSession({ attached: false, info: detail.info })
        liveStreamRef.current = undefined
        liveTargetRef.current = detail.info?.deviceUdid ?? detail.info?.device ?? null
        suppressAutoAttachRef.current = true
        setError(detail.repairError)
        return
      }
      applySession(detail.info, true)
      void refreshDevices(detail.info.deviceUdid || detail.info.device)
    }
    window.addEventListener('orca:emulator-auto-attach', onAuto)
    return () => window.removeEventListener('orca:emulator-auto-attach', onAuto)
  }, [
    applySession,
    liveStreamRef,
    liveTargetRef,
    setSession,
    setError,
    suppressAutoAttachRef,
    refreshDevices,
    worktreeId
  ])

  useEffect(() => {
    const onShutdown = (ev: Event): void => {
      const detail = (ev as CustomEvent).detail as {
        worktreeId?: string
        deviceUdid?: string | null
      }
      if (detail?.worktreeId && detail.worktreeId !== worktreeId) {
        return
      }
      clearSessionAfterShutdown(detail?.deviceUdid)
    }
    window.addEventListener(EMULATOR_LOCAL_SHUTDOWN_EVENT, onShutdown)
    return () => window.removeEventListener(EMULATOR_LOCAL_SHUTDOWN_EVENT, onShutdown)
  }, [clearSessionAfterShutdown, worktreeId])
}
