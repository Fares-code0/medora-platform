import { fireEvent } from '@testing-library/react-native';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { Checkbox } from '@/components/form/Checkbox';
import { renderWithProviders } from '@/test/render';

import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';

/**
 * On iOS an `accessible` view is one stop and hides everything inside it, so a
 * button nested in one can be seen and not reached. The message and its action
 * have to be separate stops.
 */
interface StyledNode {
  readonly props: { readonly style?: StyleProp<ViewStyle> };
}

describe('a feedback action is its own screen-reader stop', () => {
  it('keeps Retry out of the grouped error message', () => {
    const onRetry = jest.fn();
    const { getByTestId } = renderWithProviders(
      <ErrorState error={new Error('boom')} onRetry={onRetry} testID="err" />,
    );
    expect(getByTestId('err').props.accessible).toBeUndefined();
    expect(getByTestId('err-message').props.accessible).toBe(true);
    expect(getByTestId('err-message').props.accessibilityLabel).toBeTruthy();
    const retry = getByTestId('err-retry');
    expect(getByTestId('err-message').findAllByProps({ testID: 'err-retry' })).toHaveLength(0);
    fireEvent.press(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps the action out of the grouped empty message', () => {
    const onPress = jest.fn();
    const { getByTestId, getByRole } = renderWithProviders(
      <EmptyState title="No appointments" action={{ label: 'Book one', onPress }} testID="empty" />,
    );
    expect(getByTestId('empty').props.accessible).toBeUndefined();
    expect(getByTestId('empty-message').props.accessibilityLabel).toBe('No appointments');
    expect(getByTestId('empty-message').findAllByProps({ label: 'Book one' })).toHaveLength(0);
    fireEvent.press(getByRole('button', { name: 'Book one' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('Checkbox', () => {
  it('draws a square box, not the circle of a radio button', () => {
    const { getByTestId } = renderWithProviders(
      <Checkbox label="I agree" checked={false} onChange={jest.fn()} testID="agree" />,
    );
    const boxes = getByTestId('agree')
      .findAll((node: StyledNode) => StyleSheet.flatten(node.props.style)?.width === 22)
      .map((node: StyledNode) => StyleSheet.flatten(node.props.style));
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) expect(Number(box?.borderRadius)).toBeLessThan(11);
  });
});
