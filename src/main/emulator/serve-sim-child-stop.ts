import type { ChildProcess } from 'node:child_process'

export async function stopOwnedSimulatorChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Simulator helper did not exit; ownership retained.')),
      5_000
    )
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    if (!child.kill()) {
      clearTimeout(timer)
      reject(new Error('Could not stop simulator helper; ownership retained.'))
    }
  })
}
