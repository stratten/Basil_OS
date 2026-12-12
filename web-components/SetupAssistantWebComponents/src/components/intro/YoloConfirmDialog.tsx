import { BasilModalDialog } from '@shared/dialogs/BasilModalDialog'

interface Props {
  /** Goes on to the full list, where nothing has been changed yet and anything can be unticked. */
  onConfirm: () => void
  onCancel: () => void
}

/** Says what choosing YOLO means before it starts, because the name alone does not tell a person that it turns on capture, meeting detection and the Voice Listener, or that it downloads models. */
export function YoloConfirmDialog({ onConfirm, onCancel }: Props) {
  return (
    <BasilModalDialog title="Set it all up (YOLO)?" onClose={onCancel} testId="yolo-confirm-dialog">
      <p>YOLO turns on everything useful in one go, so you start with the fullest version of Basil.</p>
      <ul aria-label="What YOLO does">
        <li>It turns on Activity Capture and Meeting and Call Detection, and starts them every time Basil launches. The Voice Listener is offered too but starts unticked, because it can react to sounds that are not you. Each one asks macOS for its own permission.</li>
        <li>It downloads the models this Mac can run. If you already use a cloud model, I keep using it, and the local thinking model stays optional.</li>
        <li>Nothing changes yet. Next you see the full list, and you can untick anything before you press Do it.</li>
      </ul>
      <div className="basil-modal-actions">
        <button type="button" className="secondary-button" onClick={onCancel}>Choose another way</button>
        <button type="button" className="primary-button" onClick={onConfirm}>Show me the list</button>
      </div>
    </BasilModalDialog>
  )
}
