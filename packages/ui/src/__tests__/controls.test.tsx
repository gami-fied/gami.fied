import React, { createRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Button,
  Checkbox,
  Field,
  IconButton,
  Input,
  LogoMark,
  Radio,
  SegmentedControl,
  Switch,
  Textarea,
} from '../index';

describe('@gami/ui basic controls', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe('Button', () => {
    it('renders children, variants, and sizes with ref forwarding', () => {
      const ref = createRef<HTMLButtonElement>();
      const { rerender } = render(
        <Button ref={ref} variant="danger" size="lg">
          Delete
        </Button>
      );

      const btn = screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
      expect(ref.current).toBe(btn);
      expect(btn.className).toContain('bg-danger-600');
      expect(btn.className).toContain('h-10');
      expect(btn.disabled).toBe(false);

      rerender(
        <Button variant="outline" size="sm">
          Cancel
        </Button>
      );
      expect(btn.className).toContain('border-zinc-700');
      expect(btn.className).toContain('h-8');
    });

    it('disables button and shows spinner when isLoading is true', () => {
      const onClick = vi.fn();
      const { container } = render(
        <Button isLoading onClick={onClick}>
          Saving
        </Button>
      );

      const btn = screen.getByRole('button', { name: 'Saving' }) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
      expect(container.querySelector('.animate-spin')).not.toBeNull();
      fireEvent.click(btn);
      expect(onClick).not.toHaveBeenCalled();
    });

    it('respects disabled prop', () => {
      const onClick = vi.fn();
      render(
        <Button disabled onClick={onClick}>
          Submit
        </Button>
      );
      const btn = screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
      fireEvent.click(btn);
      expect(onClick).not.toHaveBeenCalled();
    });
  });

  describe('IconButton', () => {
    it('sets aria-label, title, type=button, and danger tone styles', () => {
      const onClick = vi.fn();
      const { rerender } = render(
        <IconButton label="Remove item" tone="danger" size="sm" onClick={onClick}>
          <span>X</span>
        </IconButton>
      );

      const btn = screen.getByRole('button', { name: 'Remove item' }) as HTMLButtonElement;
      expect(btn.type).toBe('button');
      expect(btn.getAttribute('title')).toBe('Remove item');
      expect(btn.className).toContain('w-8');
      expect(btn.className).toContain('hover:text-danger-400');

      fireEvent.click(btn);
      expect(onClick).toHaveBeenCalledTimes(1);

      rerender(
        <IconButton label="Edit item" title="Custom tooltip" disabled>
          <span>E</span>
        </IconButton>
      );
      expect(btn.getAttribute('title')).toBe('Custom tooltip');
      expect(btn.className).toContain('w-9');
      expect(btn.className).toContain('hover:text-zinc-200');
      expect(btn.disabled).toBe(true);
    });
  });

  describe('Checkbox, Radio, and Switch', () => {
    it('toggles Checkbox and syncs indeterminate state', () => {
      const onChange = vi.fn();
      const { rerender } = render(
        <Checkbox label="Select all" description="3 selected" indeterminate checked={false} onChange={onChange} />
      );

      const checkbox = screen.getByRole('checkbox', { name: /Select all/ }) as HTMLInputElement;
      expect(checkbox.indeterminate).toBe(true);
      expect(screen.getByText('3 selected')).toBeTruthy();

      fireEvent.click(checkbox);
      expect(onChange).toHaveBeenCalledTimes(1);

      rerender(<Checkbox label="Select all" indeterminate={false} checked onChange={onChange} />);
      expect(checkbox.indeterminate).toBe(false);
      expect(checkbox.checked).toBe(true);
    });

    it('renders Radio group and selects option on click', () => {
      const onChange = vi.fn();
      render(
        <div>
          <Radio name="tier" value="free" label="Free" description="Basic" defaultChecked onChange={onChange} />
          <Radio name="tier" value="pro" label="Pro" onChange={onChange} />
        </div>
      );

      const free = screen.getByRole('radio', { name: /Free/ }) as HTMLInputElement;
      const pro = screen.getByRole('radio', { name: 'Pro' }) as HTMLInputElement;
      expect(free.checked).toBe(true);
      expect(pro.checked).toBe(false);

      fireEvent.click(pro);
      expect(pro.checked).toBe(true);
      expect(free.checked).toBe(false);
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it('renders Switch with role="switch" and toggles state', () => {
      const onChange = vi.fn();
      render(<Switch label="Live mode" description="Stream events" onChange={onChange} />);

      const sw = screen.getByRole('switch', { name: /Live mode/ }) as HTMLInputElement;
      expect(sw.checked).toBe(false);
      fireEvent.click(sw);
      expect(sw.checked).toBe(true);
      expect(onChange).toHaveBeenCalledTimes(1);
    });
  });

  describe('Field, Input, and Textarea', () => {
    it('renders Field with label htmlFor vs labelId and prefers error over helperText', () => {
      const { rerender } = render(
        <Field label="API Key" htmlFor="api-key" helperText="Keep secret" messageId="api-key-msg">
          <input id="api-key" />
        </Field>
      );

      const labelEl = screen.getByText('API Key');
      expect(labelEl.tagName).toBe('LABEL');
      expect(labelEl.getAttribute('for')).toBe('api-key');
      expect(screen.getByText('Keep secret').id).toBe('api-key-msg');

      rerender(
        <Field label="Role" labelId="role-lbl" helperText="Ignored" error="Required" messageId="role-msg">
          <button type="button" aria-labelledby="role-lbl">
            Admin
          </button>
        </Field>
      );
      const spanLbl = screen.getByText('Role');
      expect(spanLbl.tagName).toBe('SPAN');
      expect(spanLbl.id).toBe('role-lbl');
      expect(screen.getByText('Required').id).toBe('role-msg');
      expect(screen.queryByText('Ignored')).toBeNull();
    });

    it('wires Input label, aria-invalid, aria-describedby, placeholder aria-label fallback, and icons', () => {
      const { rerender } = render(
        <Input
          label="Email"
          error="Invalid email"
          leftIcon={<span data-testid="left-ico">@</span>}
          rightIcon={<span data-testid="right-ico">!</span>}
        />
      );

      const input = screen.getByLabelText('Email') as HTMLInputElement;
      expect(input.getAttribute('aria-invalid')).toBe('true');
      const messageId = input.getAttribute('aria-describedby');
      expect(messageId).toBeTruthy();
      expect(document.getElementById(messageId!)?.textContent).toBe('Invalid email');
      expect(input.className).toContain('pl-10');
      expect(input.className).toContain('pr-10');
      expect(screen.getByTestId('left-ico')).toBeTruthy();
      expect(screen.getByTestId('right-ico')).toBeTruthy();

      rerender(<Input placeholder="Search users" controlSize="sm" />);
      const unnamed = screen.getByLabelText('Search users') as HTMLInputElement;
      expect(unnamed.className).toContain('h-8');
    });

    it('guards number Input against e/E/+/minus-below-zero and blurs on wheel', () => {
      const onKeyDown = vi.fn();
      render(<Input label="Points" type="number" min={0} onKeyDown={onKeyDown} />);
      const numInput = screen.getByLabelText('Points') as HTMLInputElement;

      for (const blockedKey of ['e', 'E', '+', '-']) {
        const evt = new KeyboardEvent('keydown', { key: blockedKey, bubbles: true, cancelable: true });
        numInput.dispatchEvent(evt);
        expect(evt.defaultPrevented).toBe(true);
      }

      const digitEvt = new KeyboardEvent('keydown', { key: '5', bubbles: true, cancelable: true });
      numInput.dispatchEvent(digitEvt);
      expect(digitEvt.defaultPrevented).toBe(false);
      expect(onKeyDown).toHaveBeenCalledTimes(5);

      const blurSpy = vi.spyOn(numInput, 'blur');
      fireEvent.wheel(numInput);
      expect(blurSpy).toHaveBeenCalledTimes(1);
    });

    it('allows minus key on number Input when min is negative or omitted', () => {
      render(<Input label="Delta" type="number" />);
      const numInput = screen.getByLabelText('Delta') as HTMLInputElement;
      const minusEvt = new KeyboardEvent('keydown', { key: '-', bubbles: true, cancelable: true });
      numInput.dispatchEvent(minusEvt);
      expect(minusEvt.defaultPrevented).toBe(false);
    });

    it('renders Textarea with error, helperText, and placeholder aria-label fallback', () => {
      const { rerender } = render(<Textarea label="Bio" helperText="Max 200 chars" rows={4} />);
      const textarea = screen.getByLabelText('Bio') as HTMLTextAreaElement;
      expect(textarea.getAttribute('rows')).toBe('4');
      expect(screen.getByText('Max 200 chars')).toBeTruthy();

      rerender(<Textarea placeholder="Enter JSON" error="Bad JSON" />);
      const invalid = screen.getByLabelText('Enter JSON') as HTMLTextAreaElement;
      expect(invalid.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText('Bad JSON')).toBeTruthy();
    });
  });

  describe('SegmentedControl', () => {
    it('renders options with aria-pressed and invokes onChange', () => {
      const onChange = vi.fn();
      render(
        <SegmentedControl
          label="Time range"
          size="sm"
          value="7d"
          onChange={onChange}
          options={[
            { value: '24h', label: '24h' },
            { value: '7d', label: '7d' },
            { value: '30d', label: '30d' },
          ]}
        />
      );

      const group = screen.getByRole('group', { name: 'Time range' });
      expect(group.className).toContain('h-8');

      const btn7d = screen.getByRole('button', { name: '7d' });
      const btn30d = screen.getByRole('button', { name: '30d' });
      expect(btn7d.getAttribute('aria-pressed')).toBe('true');
      expect(btn30d.getAttribute('aria-pressed')).toBe('false');

      fireEvent.click(btn30d);
      expect(onChange).toHaveBeenCalledWith('30d');
    });
  });

  describe('LogoMark', () => {
    it('is aria-hidden when decorative and exposes role="img" + title when named', () => {
      const { container, rerender } = render(<LogoMark size={32} />);
      const svg = container.querySelector('svg')!;
      expect(svg.getAttribute('width')).toBe('32');
      expect(svg.getAttribute('height')).toBe('32');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.getAttribute('role')).toBeNull();
      expect(svg.querySelector('title')).toBeNull();

      rerender(<LogoMark size={40} title="Gami.Fied" />);
      expect(svg.getAttribute('width')).toBe('40');
      expect(svg.getAttribute('aria-hidden')).toBeNull();
      expect(svg.getAttribute('role')).toBe('img');
      expect(svg.querySelector('title')?.textContent).toBe('Gami.Fied');
    });
  });
});
