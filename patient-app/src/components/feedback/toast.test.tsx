import { act, fireEvent } from '@testing-library/react-native';
import { AccessibilityInfo, StyleSheet } from 'react-native';

import { renderWithProviders } from '@/test/render';

import { Button } from '../Button';

import { useToast, useToastClearance, type ToastOptions, type ToastTone } from './Toast';

type Shot = readonly [text: string, tone?: ToastTone, options?: ToastOptions];

function Harness({ shots, clearance = 0 }: { shots: readonly Shot[]; clearance?: number }) {
  const toast = useToast();
  useToastClearance(clearance);
  return (
    <>
      {shots.map((shot, index) => (
        <Button key={index} label={`fire ${index}`} onPress={() => toast.show(...shot)} />
      ))}
    </>
  );
}

let announced: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  announced = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
});
afterEach(() => {
  announced.mockRestore();
  jest.useRealTimers();
});

const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));

describe('toasts', () => {
  it('keeps an earlier message when a second arrives, and three at most', () => {
    const view = renderWithProviders(<Harness shots={[['a'], ['b'], ['c'], ['d']]} />);
    fireEvent.press(view.getByText('fire 0'));
    fireEvent.press(view.getByText('fire 1'));
    expect(view.getByText('a')).toBeTruthy();
    expect(view.getByText('b')).toBeTruthy();

    fireEvent.press(view.getByText('fire 2'));
    fireEvent.press(view.getByText('fire 3'));
    expect(view.queryByText('a')).toBeNull();
    expect(view.getByText('d')).toBeTruthy();
  });

  it('shows the same words once, and starts their time again', () => {
    const view = renderWithProviders(<Harness shots={[['Saved', 'success']]} />);
    fireEvent.press(view.getByText('fire 0'));
    advance(3000);
    fireEvent.press(view.getByText('fire 0'));
    expect(view.getAllByText('Saved')).toHaveLength(1);
    advance(3000);
    expect(view.getByText('Saved')).toBeTruthy();
    advance(1100);
    expect(view.queryByTestId('toast')).toBeNull();
  });

  it('leaves an error up for longer than a confirmation', () => {
    const view = renderWithProviders(
      <Harness
        shots={[
          ['Saved', 'success'],
          ['Failed', 'error'],
        ]}
      />,
    );
    fireEvent.press(view.getByText('fire 0'));
    fireEvent.press(view.getByText('fire 1'));
    advance(4100);
    expect(view.queryByText('Saved')).toBeNull();
    expect(view.getByText('Failed')).toBeTruthy();
    advance(4000);
    expect(view.queryByText('Failed')).toBeNull();
  });

  it('shows a second line and announces it, once', () => {
    const view = renderWithProviders(
      <Harness shots={[['Sent', 'success', { detail: 'The hospital will reply.' }]]} />,
    );
    fireEvent.press(view.getByText('fire 0'));
    expect(view.getByText('Sent')).toBeTruthy();
    expect(view.getByText('The hospital will reply.')).toBeTruthy();
    expect(announced.mock.calls).toEqual([['The hospital will reply.']]);
  });

  it('stands above whatever the shell says covers the bottom', () => {
    const bottom = (clearance: number) => {
      const view = renderWithProviders(<Harness shots={[['a']]} clearance={clearance} />);
      fireEvent.press(view.getByText('fire 0'));
      const value = StyleSheet.flatten(view.getByTestId('toast').props.style).bottom as number;
      view.unmount();
      return value;
    };
    expect(bottom(88) - bottom(0)).toBe(88);
  });
});
