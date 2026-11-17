import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

export type EmulatorInputRepairTarget = { deviceUdid: string; displayName: string; token: string }

type EmulatorInputRepairDialogProps = {
  target: EmulatorInputRepairTarget | null
  onCancel: () => void
  onConfirm: (target: EmulatorInputRepairTarget) => void
}

export function EmulatorInputRepairDialog({
  target,
  onCancel,
  onConfirm
}: EmulatorInputRepairDialogProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent surface="security" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('components.emulator.inputRepair.title', 'Repair simulator input?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.emulator.inputRepair.description',
              'Repair restarts the simulator system UI and closes running apps. Unsaved app state may be lost.'
            )}
          </DialogDescription>
        </DialogHeader>
        {target ? (
          <div className="min-w-0 rounded-md border border-border px-3 py-2 text-xs">
            <div className="break-words">{target.displayName}</div>
            <div className="break-all font-mono text-muted-foreground">{target.deviceUdid}</div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            {t('components.emulator.inputRepair.cancel', 'Cancel')}
          </Button>
          <Button onClick={() => target && onConfirm(target)}>
            {t('components.emulator.inputRepair.confirm', 'Repair input')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
