import { useCallback, useEffect } from 'react'
import {
  cancelPendingSimulatorPaneShutdown,
  scheduleSimulatorPaneManagedShutdown
} from '@/lib/simulator/tabs/simulator-pane-shutdown-scheduler'
import type { EmulatorPaneSession, SimulatorDeviceRow } from './emulator-pane-types'

type UseEmulatorPaneLifecycleArgs = {
  mountedRef: { current: boolean }
  refreshDevices: () => Promise<SimulatorDeviceRow[]>
  tabId?: string
  worktreeId: string
}

export function useEmulatorPaneLifecycle({
  mountedRef,
  refreshDevices,
  tabId,
  worktreeId
}: UseEmulatorPaneLifecycleArgs): void {
  useEffect(() => {
    mountedRef.current = true
    cancelPendingSimulatorPaneShutdown(worktreeId)
    void refreshDevices()
    return () => {
      mountedRef.current = false
      scheduleSimulatorPaneManagedShutdown(worktreeId, tabId)
    }
  }, [mountedRef, refreshDevices, tabId, worktreeId])
}

export function useAutomaticEmulatorAttach(
  attach: (deviceTarget?: string, automatic?: boolean) => Promise<void>,
  enabled: boolean,
  loading: boolean,
  session: EmulatorPaneSession | null,
  suppressed: { current: boolean }
): void {
  useEffect(() => {
    if (!enabled || session || loading || suppressed.current) {
      return
    }
    void attach(undefined, true)
  }, [attach, enabled, loading, session, suppressed])
}

export function suspendEmulatorStreamEvents(
  target: { current: string | null },
  stream: { current: string | undefined },
  automatic: boolean
): () => void {
  const previousTarget = target.current
  const previousStream = stream.current
  if (!automatic) {
    stream.current = undefined
  }
  return () => {
    if (!stream.current && previousTarget && target.current === previousTarget) {
      stream.current = previousStream
    }
  }
}

export function useEmulatorStreamLost(
  target: { current: string | null },
  setSession: React.Dispatch<React.SetStateAction<EmulatorPaneSession | null>>
): () => void {
  return useCallback(() => {
    target.current = null
    setSession((session) => session && { ...session, attached: false })
  }, [target, setSession])
}

export function applyDefaultEmulatorSelection(
  selected: string | null,
  configured: string | null,
  select: (device: string) => void
): void {
  if (!selected && configured) {
    select(configured)
  }
}
