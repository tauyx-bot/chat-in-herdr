export class View {}
export const Editor = null, EditorState = null;
export class InputState {
  static new() { return new InputState(); }
  value() { return this.text ?? ''; }
  set_value(text) { this.text = text; }
  set_auto_grow() {}
  focus() {}
  on() {}
}
export { InputState as TextareaState };
export const checking = () => true, window = () => null;
export const div = null, image = null, svg = null, h_flex = null, v_flex = null, Popover = null,
  Input = null, TextView = null, Textarea = null, appHome = null, hc = null, notify = null,
  pickFiles = null, pickFolder = null, readTextFile = null, terminals = null, settings = () => ({zoom:1}), theme = null;
