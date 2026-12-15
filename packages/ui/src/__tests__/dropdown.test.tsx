import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dropdown, type DropdownOption } from '../dropdown';

const OPTIONS: DropdownOption[] = [
  { value: 'xp', label: 'Award XP', sublabel: 'Experience points', icon: <span data-testid="ico-xp">*</span> },
  { value: 'gems', label: 'Award Gems', sublabel: 'Store currency' },
  { value: 'badge', label: 'Grant Badge' },
];

describe('Dropdown', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders placeholder, ARIA attributes, and opens/closes on click', () => {
    const onChange = vi.fn();
    render(
      <Dropdown
        label="Reward Type"
        placeholder="Choose reward"
        options={OPTIONS}
        value={null}
        onChange={onChange}
      />
    );

    const trigger = screen.getByRole('button', { name: 'Reward Type' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    const labelledBy = trigger.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)?.textContent).toBe('Reward Type');
    expect(trigger.textContent).toContain('Choose reward');

    // Open
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Experience points')).toBeTruthy();
    expect(screen.getByTestId('ico-xp')).toBeTruthy();

    // Select an option
    fireEvent.click(screen.getByRole('button', { name: /Award Gems/ }));
    expect(onChange).toHaveBeenCalledWith('gems');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('displays selected option label, icon, and variant styling, and closes on outside mousedown', () => {
    const onChange = vi.fn();
    render(
      <div>
        <div data-testid="outside">Outside area</div>
        <Dropdown
          options={OPTIONS}
          value="xp"
          onChange={onChange}
          variant="emerald"
          align="right"
          size="sm"
        />
      </div>
    );

    const trigger = screen.getByRole('button', { name: 'Select option...' });
    expect(trigger.textContent).toContain('Award XP');
    expect(trigger.className).toContain('h-8');
    expect(screen.getByTestId('ico-xp')).toBeTruthy();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const selectedOptBtn = screen.getByRole('button', { name: /Award XP/ });
    expect(selectedOptBtn.className).toContain('text-success-400');

    fireEvent.mouseDown(screen.getByTestId('outside'));
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('supports keyboard navigation (ArrowDown, ArrowUp, Escape)', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Dropdown label="Action" options={OPTIONS} value={null} onChange={onChange} />
    );

    const trigger = screen.getByRole('button', { name: 'Action' });

    // ArrowDown from null selects first option
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith('xp');

    // Rerender with 'xp' selected, ArrowUp wraps to last option
    rerender(<Dropdown label="Action" options={OPTIONS} value="xp" onChange={onChange} />);
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith('badge');

    // Rerender with 'badge' selected, ArrowDown wraps to first option
    rerender(<Dropdown label="Action" options={OPTIONS} value="badge" onChange={onChange} />);
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith('xp');

    // Open and press Escape to close
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('renders empty state, action button, and disabled state', () => {
    const onChange = vi.fn();
    const onActionClick = vi.fn();
    const { rerender } = render(
      <Dropdown
        label="Currency"
        options={[]}
        value={null}
        onChange={onChange}
        actionLabel="+ New Currency"
        onActionClick={onActionClick}
      />
    );

    const trigger = screen.getByRole('button', { name: 'Currency' }) as HTMLButtonElement;
    fireEvent.click(trigger);
    expect(screen.getByText('No options available')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '+ New Currency' }));
    expect(onActionClick).toHaveBeenCalledTimes(1);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    rerender(
      <Dropdown label="Currency" options={OPTIONS} value="xp" onChange={onChange} disabled />
    );
    expect(trigger.disabled).toBe(true);
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});
