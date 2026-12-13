import { StackActions, type NavigationProp, type ParamListBase } from '@react-navigation/native';

/**
 * Sends a patient whose account is not linked (`409 patient_not_linked`)
 * to the linking screen — `LinkRecord`, in the Profile stack (ADR-048).
 */
export const PATIENT_LINK_ROUTE = 'LinkRecord';

/**
 * Called from inside the full-screen Booking modal, so it pops back to the
 * root's existing `Tabs` rather than navigating to it: since React
 * Navigation 7 a plain `navigate('Tabs')` from the modal pushes a second
 * tab navigator on top of it. Only the root stack declares `Tabs`, so the
 * action bubbles up to it from any nested navigator.
 */
export function openPatientLink(navigation: NavigationProp<ParamListBase>): void {
  navigation.dispatch(
    StackActions.popTo('Tabs', {
      screen: 'ProfileTab',
      params: { screen: PATIENT_LINK_ROUTE, initial: false },
    }),
  );
}
