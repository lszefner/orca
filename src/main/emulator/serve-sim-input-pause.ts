import type { ChildProcess } from 'node:child_process'

export async function setOwnedSimulatorInputPaused(
  child: ChildProcess,
  paused: boolean
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let output = ''
    const cleanup = () => {
      clearTimeout(timer)
      child.stdout?.off('data', onData)
      child.off('exit', onExit)
    }
    const onData = (chunk: Buffer) => {
      output += chunk.toString()
      if (output.includes(paused ? 'ORCA_INPUT_PAUSED\n' : 'ORCA_INPUT_RESUMED\n')) {
        cleanup()
        resolve()
      }
    }
    const onExit = () => {
      cleanup()
      reject(new Error('Simulator helper exited while updating input.'))
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Could not update simulator input.'))
    }, 5_000)
    child.stdout!.on('data', onData)
    child.once('exit', onExit)
    child.stdin!.write(paused ? 'PAUSE\n' : 'RESUME\n', (error) => {
      if (error) {
        cleanup()
        reject(error)
      }
    })
  })
}
