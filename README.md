# TaskFlow

Personal task manager: daily habits, to-dos, and learning goals with target dates and progress bars.
Dark UI with a story-style "Wrapped" year recap.

## Run

```bash
cd taskflow
pip install -r requirements.txt   # only Flask
python app.py                     # http://<server-ip>:5000  (HOST=127.0.0.1 to keep it local-only)
```

Data is stored in `data/taskflow.db` (SQLite). The session secret is generated once into `data/.secret_key`.

Optional env vars: `PORT`, `TASKFLOW_DB` (DB path), `TASKFLOW_SECRET` (session key).

## Features

- **Sign up / log in**: passwords are hashed with Werkzeug, and the session cookie lasts 30 days.
- **Daily habits**: reset each day, with a streak counter and the last 7 days shown as dots.
- **To-dos**: due date, priority, overdue highlighting, and Active/Completed filters.
- **Learning goals**: start and target date, milestones (progress = milestones done ÷ total) or a manual slider.
  The progress bar has a "today" marker showing how much of the time has passed, and the
  status reads On track / Behind pace / Overdue / Completed.
- **Wrapped**: full-screen animated story slides with your yearly stats. Tap or use the arrow keys to move, hold to pause, Esc to close.

## Layout

```
app.py               Flask API + SQLite schema
static/index.html    page shell
static/css/style.css theme & animations
static/js/app.js     SPA logic
```
