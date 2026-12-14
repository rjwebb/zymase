# zymase ui drops its token

Dec 2, 2026, rjwebb/zymase#58.

- **No token; localhost and the Host check stay.** `zymase ui` no longer
  makes a random token, puts it in the URL, or answers an API request
  without it with 401. The token got in the way of testing: opening
  `http://127.0.0.1:4747/` directly, calling the API with curl, or driving
  the app from a test all needed it first, and `--watch` had to carry it
  across restarts. The server still listens on 127.0.0.1 only, and a request
  whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` still gets
  403, against DNS rebinding. The API has no other auth; proper auth comes
  when zymase is deployed for production, not as another secret here.
