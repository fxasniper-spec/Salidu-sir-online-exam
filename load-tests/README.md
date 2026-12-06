# Online Portal Load Testing Guide (50 – 500 Concurrent Students)

## 1. Local Controlled Simulator (Zero Production Impact)
Runs all 7 examination scenarios concurrently at **50, 100, 200, 300, and 500 virtual students** against `mock-supabase-server.mjs`:
```bash
node load-tests/run-load-test.mjs
```
Results are saved to `load-tests/results-report.json`.

## 2. Running Against a Staging Supabase Free Plan Project (Recommended Before Exam Day)
Never run load tests against your production Supabase project or real student accounts.

1. Create a **staging** Supabase Free Plan project and run `public/portal/sql/supabase-free-plan-optimization.sql`.
2. Create test accounts (`test-1@students.portal.local`, etc.) in a JSON file `creds.json`:
   ```json
   [
     { "email": "test-1@students.portal.local", "password": "TestPassword123!" }
   ]
   ```
3. Run:
   ```bash
   TARGET_MODE=staging \
   SUPABASE_URL="https://YOUR-STAGING-REF.supabase.co" \
   SUPABASE_ANON_KEY="YOUR-STAGING-ANON-KEY" \
   TEST_CREDENTIALS_JSON="./creds.json" \
   node load-tests/run-load-test.mjs
   ```
   *Note: When running against live Supabase Auth from a single machine IP, stagger logins by 10–15 seconds per 25 students to avoid triggering Supabase Auth's per-IP 30-req burst limit (`429`).*
