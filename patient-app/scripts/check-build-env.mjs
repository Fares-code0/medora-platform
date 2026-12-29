/**
 * Stops a build whose configuration the app would refuse at launch.
 *
 * `src/configs/env.ts` validates the environment when the app STARTS. For a
 * build on EAS that is too late: the build succeeds, and the first person to
 * learn that the API address is missing is a tester whose app closes. This
 * loads the same module with the build's own variables, so there is one set
 * of rules and it runs before the native build does.
 *
 * EAS runs it through the `eas-build-post-install` hook in package.json. To
 * check values by hand, set them and run `npm run check:build-env`.
 */
try {
  const { env } = await import('../src/configs/env.ts');
  console.log(
    `Build configuration accepted: ${env.appEnv}, API ${env.apiBaseUrl}, ` +
      `sample data ${env.enableMocks ? 'ON' : 'off'}.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error(
    '\nThe build was stopped: an app built with this configuration would close at launch.\n' +
      'Set the variable in the matching EAS environment. See docs/RELEASE.md, "Test builds".',
  );
  process.exitCode = 1;
}
