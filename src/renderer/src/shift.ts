/**
 * Was shift held when this tick box was clicked?
 *
 * React routes a checkbox's `change` through the native `click`, so the
 * modifier keys are on the event it wraps. Read defensively: a tick box can
 * also be toggled with the space bar, where the synthesised click carries no
 * modifiers, and a test or a tool may dispatch a plain `Event`.
 */
export function shiftHeld(event: { nativeEvent: Event }): boolean {
  return (event.nativeEvent as Partial<MouseEvent>).shiftKey === true
}
