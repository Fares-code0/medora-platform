/**
 * Static image imports. Metro resolves `import x from './a.png'` (with its
 * `@2x` / `@3x` siblings) to an asset reference that `<Image source>` takes;
 * jest-expo maps it the same way in tests. Typed as React Native's own
 * `ImageSourcePropType` so a source cannot be used as anything else.
 */
declare module '*.png' {
  import type { ImageSourcePropType } from 'react-native';

  const source: ImageSourcePropType;
  export default source;
}
