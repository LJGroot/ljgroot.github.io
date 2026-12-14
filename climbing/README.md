# Climbing progression tracker

This folder contains code (HTML/CSS, JavaScript, and SQL) for a progression dashboard for sport climbing that I host on my GitHub Pages. There is a public read-only version available on the index page. Admin login allows for access to making additions and edits to the Supabase SQL data frame that is connected to the dashboard.

## Features

- Sign-in screen using Supabase Auth.
- Private cloud database.
- Add and edit sends.
- Record whether each send was indoors or outdoors.
- Delete sends from the admin edit form after confirmation.
- CSV import.
- Send-log filters support multiple selections for ascent type, style, environment,
  and year, plus an inclusive minimum/maximum grade range.
- Send-log search supports route and crag terms, quoted phrases, `AND`, `OR`, and
  exclusions with `-`; grade filtering is handled by the grade-range dropdown.
- Dashboard with
  - highlight tiles:
    - number of valid sends, current level, average projecting grade,
      hardest send, yearly goal
  - Progress chart comparing the overall top-ten score, flash/onsight-only score,
    and average grade of active projects
  - Valid-sends-by-grade chart with an x-axis spanning the lowest to highest valid send grade, without extra grade padding
  - Interactive table with logged sends
  - Grade pyramid above the send log, with active projects shown as grey
    crosshatched segments in the same bars as matching sends, active filters listed, and a y-axis
    spanning the grade range of matching entries
- Project log below the send log, with active projects kept separate from sends.
  Admin users can add, edit, and delete projects, abandon them, or promote them to sends by
  entering the send date, ascent type, and climbing style. Abandoned and promoted projects are
  retained privately; only active projects appear on the public dashboard. The
  average projecting grade tile uses the mean base score of active projects
  without ascent-type or lead-style bonuses. The chart backfills current active
  projects at their recorded start dates using their current grades; later
  grade edits update the history retroactively from that project's start date.
  Projects already abandoned or promoted are excluded from the initial backfill.
- Score logic for sent routes:
  - Based on French grading system
    - base number grade (1 - 9)
      - open ended scale but no routes graded higher than 9 currently exist.
    - letter (a, b, c) and + symbol modifiers
      - total of 3 × 2 = 6 increments per base grade
  - Lower limit 5a, upper limit 9c+
    - grades indexed with 5a as starting point (0)
  - 500 + index × (100 ÷ 6)
    - examples
      - 6a+ → 500 + 7 × (100 ÷ 6) = 616.67
      - 7b  → 500 + 14 × (100 ÷ 6) = 733.33
  - RP = base grade value
  - FL = base grade value plus 5
  - OS = base grade value plus 10
  - Lead style (LD) adds 5 points; top-rope style (TR) adds no style bonus
  - Combined ascent-type and style bonuses max out at 15, less than one
    French-grade step (about 16.67 points)
  - Valid sends are those from the previous 180 days.
  - Current climbing level is based on the top 10 valid sends; unused slots
    are filled with the 5a baseline score (500), not zero.
  - The flash/onsight chart line uses only flash (FL) and on-sight (OS) sends;
    it uses the top 5 valid sends, with unused slots filled by the 5a baseline.

## Setup

### 0. Create a location to host the dashboard

If you don't have a domain to host the dashboard, the easiest way to do this is by creating a GitHub pages website.
You can do this by creating a new repository called [username].github.io in your GitHub repositories page.

### 1. Create a Supabase project

Create a project at <https://supabase.com>.

### 2. Create the database table

Open:

    SQL Editor → New query

Copy the entire contents of `supabase-schema.sql`, paste it, and run it.

### 3. Create your account and password

Go to:

    Authentication → Users

Create a user with your email address and your own password.

For a personal tracker, disable new public sign-ups after creating your account:

    Authentication → Providers → Email

This password is managed by Supabase. It is not stored in the GitHub repository.

### 4. Configure allowed URLs

In Supabase, go to:

    Authentication → URL Configuration
    
Set:

    Site URL:
    https://[username].github.io/
    
Add this Redirect URL:

    https://[username].github.io/
    
### 5. Add the project credentials

In Supabase:

    Project Settings → API
    
Copy:

- Project URL
- Publishable key / anon key

Paste them into `assets/config.js`.

Never use or publish the `service_role` key in this project.

### 6. Import historic sends

Export any archival sends in CSV format with exactly these column names:

    gym_crag,sent_on,route,grade,ascent_type,style,environment

Notes:

- gym_crag: character string
- sent_on: date, use format YYYY-MM-DD
- route: character string
- grade: French grading style, lower than 6a not allowed in current app.js code
- ascent_type: RP, FL, OS (redpoint, flash, on-sight)
- style: TR, LD (toprope, lead)
- environment: `indoor` for gym routes or `outdoor` for natural rock

Example:

    gym_crag,sent_on,route,grade,ascent_type,style,environment
    HS,2026-10-01,Wit crimps,7a+,RP,TR,indoor
    Cuzoul plage,2026-08-07,Vibrosaure,7a+,RP,LD,outdoor
    
After signing in, download the CSV template from the admin page, fill it in,
and use the `Import CSV` button on the tracker page.

### 7. Publish with GitHub Pages

In the repository that powers `[username].github.io`:

1. Use root folder or create a folder named `climbing`.
2. Copy all files (`README.md`, `index.html`, `admin.html`, `supabase-schema.sql`) and `assets` folder (containing `app.js`, `config.js`, `styles.css`).
3. Commit and push.

Make sure that the workflow Deploy to GitHub Pages is enabled (see Actions).

If the page was deployed in a `/climbing/` subfolder, the page will be available at:

    https://[username].github.io/climbing/

If the page was deployed in the root folder, the page will be available at:

    https://[username].github.io/

## Privacy

The website files themselves do not contain your climbing data. The data is stored in Supabase. Only your signed-in account can add, update, or delete sends and manage projects. The public dashboard intentionally makes send details and active project details (gym/crag, route, grade, style, environment, and project start date) visible to anyone; it does not expose the associated user ID. The project progression chart also shows dated snapshots of the public active-project average and count. Abandoned and promoted projects are not shown publicly.

## Note on hard-send counts and grade pyramids

The dashboard counts routes graded 7a or harder as hard sends. This threshold is used for the hard-send dashboard tiles and can be changed in `app.js`. Update the corresponding `article` elements in both `index.html` and `admin.html` if you change the threshold.

The grade pyramid above the send log reflects the current search and filters.
Active projects appear as grey crosshatched segments in the same bars as sends,
not as sends themselves. Filters apply to projects where the field is available;
ascent-type filters apply only to sends. When a year filter is selected, the
pyramid shows sends only and omits active projects.
Its y-axis extends from the easiest recognised matching grade to the hardest,
with no extra grade padding at either end.

## Note on updating existing set-ups

If you already have a climbing tracker database that does not have the yearly goal tracking:

    create table if not exists public.yearly_goals (
      user_id uuid not null default auth.uid()
        references auth.users(id) on delete cascade,
      year integer not null check (year >= 2000),
      target integer not null check (target > 0),
      primary key (user_id, year)
    );

    alter table public.yearly_goals enable row level security;

    create policy "Users can view their own yearly goals"
    on public.yearly_goals for select to authenticated
    using ((select auth.uid()) = user_id);

    create policy "Users can add their own yearly goals"
    on public.yearly_goals for insert to authenticated
    with check ((select auth.uid()) = user_id);

    create policy "Users can update their own yearly goals"
    on public.yearly_goals for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

    grant select, insert, update on table public.yearly_goals to authenticated;

    create or replace view public.public_yearly_goals as
    select year, target
    from public.yearly_goals;

    grant select on public.public_yearly_goals to anon, authenticated;
    grant usage on schema public to anon, authenticated;

If you already have a climbing tracker database that does not have the environment variable in the data table, run
`supabase-environment-migration.sql` once instead. It adds the environment
column, labels several known exact gym names `HS`, `Centraal`, `Noardwand`, `NCC`,
`Rotterdam`, and `CN Amsterdam` as indoor, and labels other existing locations
as outdoor. It also updates the public view used by the index dashboard.

If your database already exists, run `supabase-projects-migration.sql` in the
Supabase SQL Editor to create the projects table, public active-project view,
project-grade snapshot history, and project-to-send promotion function. The
initial backfill uses only projects that are active when the migration first
runs. Their current grades are assumed to have applied since their recorded
start dates; abandoned and promoted projects are not inferred into that
history. Later grade edits to active projects update snapshots retroactively
from their start dates. The migration tracks whether this initial backfill has
run, so rerunning the script to update its functions will not repeat or reset
that backfill.

If the SQL data table is already set up, run this once to enable deletes for signed-in users:

  grant delete on table public.sends to authenticated;
  