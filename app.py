"""TaskFlow — personal task, habit and learning-goal tracker.

Run:  python app.py   (then open http://127.0.0.1:5000)
"""
import os
import re
import secrets
import sqlite3
from datetime import date, datetime, timedelta
from functools import wraps

from flask import Flask, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.environ.get("TASKFLOW_DB", os.path.join(DATA_DIR, "taskflow.db"))
# Postgres (Vercel/Neon/Supabase) when DATABASE_URL is set, otherwise local SQLite.
DATABASE_URL = (os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or "").replace(
    "postgres://", "postgresql://", 1)
USE_PG = bool(DATABASE_URL)
ON_VERCEL = bool(os.environ.get("VERCEL"))

if USE_PG:
    import psycopg
    from psycopg.rows import dict_row
else:
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)


def _secret_key():
    if os.environ.get("TASKFLOW_SECRET"):
        return os.environ["TASKFLOW_SECRET"]
    if ON_VERCEL:
        raise RuntimeError("Set the TASKFLOW_SECRET environment variable in Vercel project settings")
    os.makedirs(DATA_DIR, exist_ok=True)
    path = os.path.join(DATA_DIR, ".secret_key")
    if not os.path.exists(path):
        with open(path, "w") as f:
            f.write(secrets.token_hex(32))
        os.chmod(path, 0o600)
    with open(path) as f:
        return f.read().strip()


app = Flask(__name__, static_folder="static", static_url_path="/static")
app.config.update(
    SECRET_KEY=_secret_key(),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=ON_VERCEL,
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tasks (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('todo','daily','learning')),
    title        TEXT NOT NULL,
    notes        TEXT NOT NULL DEFAULT '',
    priority     TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
    due_date     TEXT,
    start_date   TEXT,
    target_date  TEXT,
    progress     INTEGER NOT NULL DEFAULT 0,
    done         INTEGER NOT NULL DEFAULT 0,
    completed_on TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS milestones (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    title   TEXT NOT NULL,
    done    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS daily_log (
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    day     TEXT NOT NULL,
    PRIMARY KEY (task_id, day)
);
CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id);
CREATE INDEX IF NOT EXISTS idx_ms_task ON milestones(task_id);
"""

PG_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            SERIAL PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE TABLE IF NOT EXISTS tasks (
    id           SERIAL PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('todo','daily','learning')),
    title        TEXT NOT NULL,
    notes        TEXT NOT NULL DEFAULT '',
    priority     TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
    due_date     TEXT,
    start_date   TEXT,
    target_date  TEXT,
    progress     INTEGER NOT NULL DEFAULT 0,
    done         INTEGER NOT NULL DEFAULT 0,
    completed_on TEXT,
    created_at   TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE TABLE IF NOT EXISTS milestones (
    id      SERIAL PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    title   TEXT NOT NULL,
    done    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS daily_log (
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    day     TEXT NOT NULL,
    PRIMARY KEY (task_id, day)
);
CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id);
CREATE INDEX IF NOT EXISTS idx_ms_task ON milestones(task_id);
"""

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


# ----------------------------------------------------------------- database
if USE_PG:
    IntegrityError = psycopg.IntegrityError
else:
    IntegrityError = sqlite3.IntegrityError


class DB:
    """Tiny wrapper so the same '?'-style SQL runs on SQLite and Postgres."""

    def __init__(self, conn):
        self.conn = conn

    def execute(self, sql, params=()):
        if USE_PG:
            return self.conn.execute(sql.replace("?", "%s"), params)
        return self.conn.execute(sql, params)

    def insert(self, sql, params=()):
        """INSERT and return the new row id."""
        if USE_PG:
            return self.conn.execute(sql.replace("?", "%s") + " RETURNING id", params).fetchone()["id"]
        return self.conn.execute(sql, params).lastrowid

    def commit(self):
        self.conn.commit()

    def rollback(self):
        self.conn.rollback()

    def close(self):
        self.conn.close()


def _connect():
    if USE_PG:
        return DB(psycopg.connect(DATABASE_URL, row_factory=dict_row))
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return DB(conn)


def get_db():
    if "db" not in g:
        g.db = _connect()
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    if USE_PG:
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute(PG_SCHEMA)
    else:
        with sqlite3.connect(DB_PATH) as conn:
            conn.executescript(SCHEMA)


# ----------------------------------------------------------------- helpers
def err(msg, code=400):
    return jsonify({"error": msg}), code


def login_required(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        if "uid" not in session:
            return err("Not signed in", 401)
        return fn(*a, **kw)
    return wrapper


def parse_date(value):
    if value in (None, ""):
        return None
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ValueError("Dates must be YYYY-MM-DD")
    datetime.strptime(value, "%Y-%m-%d")
    return value


def client_today():
    """The browser sends its local date so 'today' matches the user's timezone."""
    raw = request.headers.get("X-Client-Date", "")
    try:
        return datetime.strptime(raw, "%Y-%m-%d").date()
    except ValueError:
        return date.today()


def own_task(db, task_id):
    return db.execute(
        "SELECT * FROM tasks WHERE id = ? AND user_id = ?", (task_id, session["uid"])
    ).fetchone()


def streak_of(days, today):
    """Consecutive days ending today (or yesterday if today isn't ticked yet)."""
    s = set(days)
    cur = today if today.isoformat() in s else today - timedelta(days=1)
    n = 0
    while cur.isoformat() in s:
        n += 1
        cur -= timedelta(days=1)
    return n


def best_streak(days):
    if not days:
        return 0
    ds = sorted(datetime.strptime(d, "%Y-%m-%d").date() for d in set(days))
    best = run = 1
    for a, b in zip(ds, ds[1:]):
        run = run + 1 if (b - a).days == 1 else 1
        best = max(best, run)
    return best


def serialize(db, row, today):
    t = dict(row)
    t["done"] = bool(t["done"])
    if t["kind"] == "daily":
        days = [r["day"] for r in db.execute("SELECT day FROM daily_log WHERE task_id = ?", (t["id"],))]
        ds = set(days)
        t["done_today"] = today.isoformat() in ds
        t["streak"] = streak_of(days, today)
        t["best_streak"] = best_streak(days)
        t["total_checkins"] = len(days)
        t["last7"] = [(today - timedelta(days=i)).isoformat() in ds for i in range(6, -1, -1)]
    elif t["kind"] == "learning":
        ms = [dict(m) for m in db.execute(
            "SELECT id, title, done FROM milestones WHERE task_id = ? ORDER BY id", (t["id"],))]
        for m in ms:
            m["done"] = bool(m["done"])
        t["milestones"] = ms
        if ms:
            t["progress"] = round(100 * sum(m["done"] for m in ms) / len(ms))
        t["time_pct"] = None
        t["days_left"] = None
        if t["target_date"]:
            target = datetime.strptime(t["target_date"], "%Y-%m-%d").date()
            start = (datetime.strptime(t["start_date"], "%Y-%m-%d").date()
                     if t["start_date"] else datetime.strptime(t["created_at"][:10], "%Y-%m-%d").date())
            span = max((target - start).days, 1)
            t["time_pct"] = max(0, min(100, round(100 * (today - start).days / span)))
            t["days_left"] = (target - today).days
        if t["progress"] >= 100:
            t["status"] = "completed"
        elif t["days_left"] is not None and t["days_left"] < 0:
            t["status"] = "overdue"
        elif t["time_pct"] is not None and t["progress"] + 10 < t["time_pct"]:
            t["status"] = "behind"
        else:
            t["status"] = "on_track"
    return t


# ----------------------------------------------------------------- auth
@app.post("/api/signup")
def signup():
    d = request.get_json(silent=True) or {}
    name = (d.get("name") or "").strip()
    email = (d.get("email") or "").strip().lower()
    pw = d.get("password") or ""
    if not name:
        return err("Please tell us your name")
    if not EMAIL_RE.match(email):
        return err("Please enter a valid email")
    if len(pw) < 8:
        return err("Password must be at least 8 characters")
    db = get_db()
    try:
        uid = db.insert(
            "INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)",
            (name, email, generate_password_hash(pw)),
        )
        db.commit()
    except IntegrityError:
        db.rollback()
        return err("An account with that email already exists", 409)
    session.clear()
    session.permanent = True
    session["uid"] = uid
    return jsonify({"id": uid, "name": name, "email": email})


@app.post("/api/login")
def login():
    d = request.get_json(silent=True) or {}
    email = (d.get("email") or "").strip().lower()
    pw = d.get("password") or ""
    u = get_db().execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if not u or not check_password_hash(u["password_hash"], pw):
        return err("Incorrect email or password", 401)
    session.clear()
    session.permanent = True
    session["uid"] = u["id"]
    return jsonify({"id": u["id"], "name": u["name"], "email": u["email"]})


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify({"ok": True})


@app.get("/api/me")
@login_required
def me():
    u = get_db().execute("SELECT id, name, email FROM users WHERE id = ?", (session["uid"],)).fetchone()
    if not u:
        session.clear()
        return err("Not signed in", 401)
    return jsonify(dict(u))


# ----------------------------------------------------------------- tasks
@app.get("/api/tasks")
@login_required
def list_tasks():
    db, today = get_db(), client_today()
    rows = db.execute(
        "SELECT * FROM tasks WHERE user_id = ? ORDER BY done, "
        "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, "
        "COALESCE(due_date, target_date, '9999'), id DESC",
        (session["uid"],),
    ).fetchall()
    return jsonify([serialize(db, r, today) for r in rows])


def _clean_fields(d, partial):
    out = {}
    if "title" in d or not partial:
        title = (d.get("title") or "").strip()
        if not title:
            raise ValueError("Title is required")
        out["title"] = title[:200]
    if "notes" in d:
        out["notes"] = str(d.get("notes") or "")[:2000]
    if "priority" in d:
        if d["priority"] not in ("low", "medium", "high"):
            raise ValueError("Invalid priority")
        out["priority"] = d["priority"]
    for f in ("due_date", "start_date", "target_date"):
        if f in d:
            out[f] = parse_date(d[f])
    if "progress" in d:
        out["progress"] = max(0, min(100, int(d["progress"])))
    return out


@app.post("/api/tasks")
@login_required
def create_task():
    d = request.get_json(silent=True) or {}
    kind = d.get("kind")
    if kind not in ("todo", "daily", "learning"):
        return err("Invalid task type")
    try:
        f = _clean_fields(d, partial=False)
    except (ValueError, TypeError) as e:
        return err(str(e))
    today = client_today()
    if kind == "learning":
        if not f.get("target_date"):
            return err("Learning goals need a target date")
        if not f.get("start_date"):
            f["start_date"] = today.isoformat()
        if f["target_date"] < f["start_date"]:
            return err("Target date must be after the start date")
    f.update(user_id=session["uid"], kind=kind)
    cols = ", ".join(f)
    db = get_db()
    new_id = db.insert(f"INSERT INTO tasks ({cols}) VALUES ({', '.join('?' * len(f))})", list(f.values()))
    for m in d.get("milestones") or []:
        m = str(m).strip()
        if m:
            db.execute("INSERT INTO milestones (task_id, title) VALUES (?, ?)", (new_id, m[:200]))
    db.commit()
    return jsonify(serialize(db, own_task(db, new_id), today)), 201


@app.patch("/api/tasks/<int:tid>")
@login_required
def update_task(tid):
    db, today = get_db(), client_today()
    t = own_task(db, tid)
    if not t:
        return err("Task not found", 404)
    d = request.get_json(silent=True) or {}
    try:
        f = _clean_fields(d, partial=True)
    except (ValueError, TypeError) as e:
        return err(str(e))
    if t["kind"] == "learning" and "progress" in f:
        f["done"] = int(f["progress"] >= 100)
        f["completed_on"] = today.isoformat() if f["done"] else None
    if f:
        sets = ", ".join(f"{k} = ?" for k in f)
        db.execute(f"UPDATE tasks SET {sets} WHERE id = ?", [*f.values(), tid])
        db.commit()
    return jsonify(serialize(db, own_task(db, tid), today))


@app.delete("/api/tasks/<int:tid>")
@login_required
def delete_task(tid):
    db = get_db()
    if not own_task(db, tid):
        return err("Task not found", 404)
    db.execute("DELETE FROM tasks WHERE id = ?", (tid,))
    db.commit()
    return jsonify({"ok": True})


@app.post("/api/tasks/<int:tid>/toggle")
@login_required
def toggle_task(tid):
    db, today = get_db(), client_today()
    t = own_task(db, tid)
    if not t:
        return err("Task not found", 404)
    if t["kind"] == "daily":
        day = today.isoformat()
        hit = db.execute("SELECT 1 FROM daily_log WHERE task_id = ? AND day = ?", (tid, day)).fetchone()
        if hit:
            db.execute("DELETE FROM daily_log WHERE task_id = ? AND day = ?", (tid, day))
        else:
            db.execute("INSERT INTO daily_log (task_id, day) VALUES (?, ?)", (tid, day))
    else:
        done = 0 if t["done"] else 1
        db.execute(
            "UPDATE tasks SET done = ?, completed_on = ? WHERE id = ?",
            (done, today.isoformat() if done else None, tid),
        )
    db.commit()
    return jsonify(serialize(db, own_task(db, tid), today))


def _sync_learning(db, tid, today):
    ms = db.execute("SELECT done FROM milestones WHERE task_id = ?", (tid,)).fetchall()
    if ms:
        done = int(all(m["done"] for m in ms))
        prev = own_task(db, tid)
        db.execute(
            "UPDATE tasks SET done = ?, completed_on = ? WHERE id = ?",
            (done, (prev["completed_on"] or today.isoformat()) if done else None, tid),
        )


@app.post("/api/tasks/<int:tid>/milestones")
@login_required
def add_milestone(tid):
    db, today = get_db(), client_today()
    t = own_task(db, tid)
    if not t or t["kind"] != "learning":
        return err("Learning goal not found", 404)
    title = ((request.get_json(silent=True) or {}).get("title") or "").strip()
    if not title:
        return err("Milestone needs a title")
    db.execute("INSERT INTO milestones (task_id, title) VALUES (?, ?)", (tid, title[:200]))
    _sync_learning(db, tid, today)
    db.commit()
    return jsonify(serialize(db, own_task(db, tid), today))


def _own_milestone(db, mid):
    return db.execute(
        "SELECT m.* FROM milestones m JOIN tasks t ON t.id = m.task_id WHERE m.id = ? AND t.user_id = ?",
        (mid, session["uid"]),
    ).fetchone()


@app.post("/api/milestones/<int:mid>/toggle")
@login_required
def toggle_milestone(mid):
    db, today = get_db(), client_today()
    m = _own_milestone(db, mid)
    if not m:
        return err("Milestone not found", 404)
    db.execute("UPDATE milestones SET done = 1 - done WHERE id = ?", (mid,))
    _sync_learning(db, m["task_id"], today)
    db.commit()
    return jsonify(serialize(db, own_task(db, m["task_id"]), today))


@app.delete("/api/milestones/<int:mid>")
@login_required
def delete_milestone(mid):
    db, today = get_db(), client_today()
    m = _own_milestone(db, mid)
    if not m:
        return err("Milestone not found", 404)
    db.execute("DELETE FROM milestones WHERE id = ?", (mid,))
    _sync_learning(db, m["task_id"], today)
    db.commit()
    return jsonify(serialize(db, own_task(db, m["task_id"]), today))


# ----------------------------------------------------------------- wrapped stats
@app.get("/api/wrapped")
@login_required
def wrapped():
    db, today = get_db(), client_today()
    uid, year = session["uid"], str(today.year)
    rows = [serialize(db, r, today) for r in db.execute("SELECT * FROM tasks WHERE user_id = ?", (uid,))]

    todos_done = [t for t in rows if t["kind"] == "todo" and t["done"] and (t["completed_on"] or "").startswith(year)]
    habits = [t for t in rows if t["kind"] == "daily"]
    goals = [t for t in rows if t["kind"] == "learning"]

    checkins = db.execute(
        "SELECT d.day FROM daily_log d JOIN tasks t ON t.id = d.task_id WHERE t.user_id = ? AND d.day LIKE ?",
        (uid, year + "%"),
    ).fetchall()
    checkin_days = [r["day"] for r in checkins]

    weekday = [0] * 7
    for day in checkin_days + [t["completed_on"] for t in todos_done] + \
            [t["completed_on"] for t in goals if t["done"] and (t["completed_on"] or "").startswith(year)]:
        weekday[datetime.strptime(day, "%Y-%m-%d").weekday()] += 1

    top_habit = max(habits, key=lambda h: (h["best_streak"], h["total_checkins"]), default=None)
    top_goal = max((g_ for g_ in goals), key=lambda g_: g_["progress"], default=None)
    week_possible = len(habits) * 7
    week_hits = sum(sum(h["last7"]) for h in habits)
    consistency = round(100 * week_hits / week_possible) if week_possible else 0
    avg_progress = round(sum(g_["progress"] for g_ in goals) / len(goals)) if goals else 0
    goals_completed = sum(1 for g_ in goals if g_["progress"] >= 100)
    active_days = len(set(checkin_days) | {t["completed_on"] for t in todos_done})

    if consistency >= 75 and habits:
        persona = ("The Unstoppable", "Day after day, you showed up. Consistency is your superpower.")
    elif avg_progress >= 50 and goals:
        persona = ("The Scholar", "Always learning, always levelling up. Knowledge is your playground.")
    elif len(todos_done) >= 10:
        persona = ("The Finisher", "Lists don't stand a chance. You get things done.")
    else:
        persona = ("The Rising Star", "Every big run starts with a first step. Yours has begun.")

    return jsonify({
        "year": today.year,
        "tasks_completed": len(todos_done),
        "checkins": len(checkin_days),
        "active_days": active_days,
        "habits": len(habits),
        "consistency": consistency,
        "top_habit": {"title": top_habit["title"], "best_streak": top_habit["best_streak"],
                      "streak": top_habit["streak"]} if top_habit else None,
        "goals": len(goals),
        "goals_completed": goals_completed,
        "avg_progress": avg_progress,
        "top_goal": {"title": top_goal["title"], "progress": top_goal["progress"],
                     "days_left": top_goal["days_left"]} if top_goal else None,
        "weekday": weekday,
        "power_day": WEEKDAYS[weekday.index(max(weekday))] if any(weekday) else None,
        "persona": {"name": persona[0], "blurb": persona[1]},
    })


# ----------------------------------------------------------------- frontend
@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


init_db()

if __name__ == "__main__":
    app.run(host=os.environ.get("HOST", "0.0.0.0"), port=int(os.environ.get("PORT", 5000)), debug=False)
