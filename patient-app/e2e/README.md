# End-to-end journeys

`npm run test:e2e` mounts the whole app under Jest, with its real HTTP adapters,
and walks it against a running backend: a wrong password then sign-in, a restart
and sign-out, booking, a reschedule request, and cancelling with a reason. The
backend is also asked directly what it recorded.

**It is not a device test.** Jest stands in for the phone, so native layout,
gestures, the keychain and screen readers are not covered. `npm test` and CI do
not run it, because it needs a backend.

## Run it

1. Start PostgreSQL and Redis, and fill in `backend/.env` from its example, with
   `APP_ENV=development`.
2. In `backend/`: `npm run db:deploy`, `npm run db:seed`, `npm run build`, `npm start`.
3. In `patient-app/`: `npm run test:e2e`.

Use a disposable database. The journeys publish times, book and cancel, and
they refuse any backend that is not on this machine.

| Variable           | Default                         |
| ------------------ | ------------------------------- |
| `E2E_API_BASE_URL` | `http://localhost:3000/api/v1`  |
| `E2E_PASSWORD`     | The development seed's password |
