// A choice among a few options, drawn by the app (React Aria Select) rather than by the browser: the same list in
// every browser, the same look as the other menus of Écrire.
import { Button, ListBox, ListBoxItem, Popover, Select, SelectValue } from 'react-aria-components';
import s from './Compose.module.css';
import { IconChevronDown } from './icons.tsx';

export type PickerOption = { value: string; label: string };

export function Picker({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id?: string;
  /** The name of the control for assistive technology. */
  label: string;
  value: string;
  options: readonly PickerOption[];
  onChange: (value: string) => void;
}) {
  return (
    <Select
      aria-label={label}
      selectedKey={value}
      onSelectionChange={(key) => {
        if (key !== null) onChange(String(key));
      }}
      className={s.picker}
    >
      <Button id={id} className={s.pickerBtn}>
        <SelectValue className={s.pickerValue} />
        <IconChevronDown />
      </Button>
      <Popover placement="bottom start" offset={4} className={`${s.popover} ${s.pickerPop}`}>
        <ListBox className={s.suggestions}>
          {options.map((o) => (
            <ListBoxItem key={o.value} id={o.value} textValue={o.label} className={s.suggestion}>
              {o.label}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}
