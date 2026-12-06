# Exam Portal — Master Template (Vercel + Supabase + Cloudflare R2)

A reusable online examination and class management portal template supporting timed MCQ exams, PDF-based MCQ exams, multi-institute & exam-year batch targeting, NIC auto-password creation, bulk CSV student import, WhatsApp result/login sharing, rankings & PDF/PNG/CSV exports, and manual backup/restore.

## Architecture & Key Files

- **Custom Landing Page:**
  - `/index.html` — Main public landing page (editable per teacher/institute)
  - `/public/assets/css/frontpage.css` & `/public/assets/css/sections.css` — Landing page styling
  - `/public/assets/js/frontpage.js` & `/public/assets/js/sections.js` — Landing page configuration, links, and WhatsApp inquiry defaults
  - `/public/assets/teacher-placeholder.svg` — Default instructor portrait placeholder (replace with your instructor portrait)
- **Exam Portal (Student & Admin):**
  - `/public/portal/index.html` — Core portal SPA (MCQ exam builder/runner, student management, bulk CSV import, institutes & exam years, settings)
  - `/public/portal/pdf-exam-admin.js` & `/public/portal/pdf-exam-student.js` — PDF MCQ exam authoring, R2 PDF streaming, and timed attempt runner
  - `/public/portal/ranking-system.js` & `/public/portal/ranking-export.js` — Published leaderboards and branded PDF / 1080px PNG / CSV exporters
  - `/public/portal/backup-restore.js` — Full manual JSON backup and restore
- **Backend API & Cloud Storage:**
  - `/server.ts` — Local Express + Vite dev/prod server (`npm run dev` / `npm start`)
  - `/api/admin/bulk-students.ts`, `/api/r2/upload.ts`, `/api/r2/object.ts` — Vercel Serverless Functions (mirrors `/server.ts` routes)

## New Instance Setup Checklist

1. **Install Dependencies:**
   ```bash
   npm install
   ```
2. **Configure Environment Variables:**
   Copy `.env.example` to `.env` (for local dev) and configure the same variables in your **Vercel** project settings:
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   - `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`
3. **Configure Browser Supabase Keys:**
   Update `window.SUPABASE_CONFIG` in `/public/assets/js/supabase-config.js` with your new Supabase project's `url` and `publishableKey`.
4. **Provision Supabase Database Schema & RPCs:**
   Run `/public/portal/sql/consolidated-portal-fix.sql` in the Supabase SQL Editor, and add your Admin user UUID to the `admins` table.
5. **Customize Teacher / Institute Branding:**
   - Edit `/index.html`, `/public/assets/js/frontpage.js`, `/public/assets/js/sections.js`, and replace `/public/assets/teacher-placeholder.svg` for your custom landing page.
   - Update `window.RANKING_TEMPLATE_CONFIG` in `/public/portal/ranking-export.js` (name, qualification, photo path, domain, WhatsApp number, and monogram letters).
   - Sign in as Admin in `/portal/index.html` and save your institute name, contact email, institutes list, and exam years under **Settings** & **Exam Years**.
