import { MAX_PEOPLE, MIN_PEOPLE } from '../lib/marmitas';
import { Icon } from './Icon';

/** Quantas pessoas comem: de 1 a 8, com botões grandes para o celular. */
export function PeopleStepper({
  value,
  onChange,
  labelledBy,
}: {
  value: number;
  onChange: (n: number) => void;
  labelledBy?: string;
}) {
  return (
    <div className="people-step" role="group" aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : 'Quantas pessoas comem'}>
      <button
        type="button"
        className="icon-btn"
        onClick={() => onChange(value - 1)}
        disabled={value <= MIN_PEOPLE}
        aria-label="Menos uma pessoa"
      >
        <Icon name="minus" size={18} />
      </button>
      <output aria-live="polite">
        <b>{value}</b> {value === 1 ? 'pessoa' : 'pessoas'}
      </output>
      <button
        type="button"
        className="icon-btn"
        onClick={() => onChange(value + 1)}
        disabled={value >= MAX_PEOPLE}
        aria-label="Mais uma pessoa"
      >
        <Icon name="plus" size={18} />
      </button>
    </div>
  );
}
