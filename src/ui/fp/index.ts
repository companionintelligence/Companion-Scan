/**
 * The redesign's components (wave 29, docs/factory/29-footprint-redesign/0002), one module each, styled in
 * public/styles/app.css under `.page-scan .fp-*`. The confirm sheet and the toast are callable from anywhere on the
 * scan page through {@link confirm} and {@link toast}.
 */
import { confirmSheet, type ConfirmOptions } from './confirm.ts'
import { showToast, type ToastHandle, type ToastOptions } from './toast.ts'

export { backStack, createBackStack, type BackLayer, type BackStack, type CloseReason, type LayerHandle } from './back-stack.ts'
export { fpButton, setButtonBusy, setButtonUnavailable, type ButtonKind, type ButtonOptions } from './button.ts'
export { fpChip, fpChips, setChipSelected, type ChipOptions } from './chip.ts'
export { confirmSheet, type ConfirmOptions } from './confirm.ts'
export { h, iconEl } from './dom.ts'
export { fpField, setFieldError, type Field, type FieldOptions } from './field.ts'
export { fpMark } from './mark.ts'
export { fpEmpty, fpErrorCard, fpPrimer, type EmptyOptions, type ErrorCardOptions, type PrimerOptions } from './notices.ts'
export { fpPill, type PillKind, type PillOptions } from './pill.ts'
export { fpList, fpRow, type RowOptions, type RowTrailing } from './row.ts'
export { fpSegmented, type SegmentedOptions } from './segmented.ts'
export { fpSheetNote, openSheet, setSheetBusy, type SheetHandle, type SheetOptions } from './sheet.ts'
export { fpSwitch, setSwitchBusy, setSwitchLocked, setSwitchOn, type SwitchOptions } from './switch.ts'
export { showToast, TOAST_MS, TOAST_WITH_ACTION_MS, type ToastHandle, type ToastKind, type ToastOptions } from './toast.ts'
export { fpBarButton, fpTopBar, setTopBarOffline, setTopBarScrolled, type BarAction, type TopBarOptions } from './topbar.ts'

/** The confirm sheet, on the scan page. */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  return confirmSheet(document, options)
}

/** A toast, on the scan page. */
export function toast(options: ToastOptions): ToastHandle {
  return showToast(document, options)
}
