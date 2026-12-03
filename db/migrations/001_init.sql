-- Exercise Video Studio — initial schema

CREATE TABLE exercises (
  id                       serial PRIMARY KEY,
  slug                     text NOT NULL UNIQUE,
  name                     text NOT NULL,
  description              text NOT NULL,
  instructions             text NOT NULL,
  muscle_groups            text[] NOT NULL DEFAULT '{}',
  back_issue_restrictions  jsonb NOT NULL DEFAULT '[]',
  raw_json                 jsonb NOT NULL DEFAULT '{}',
  refinement               text NOT NULL DEFAULT '',
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE exercise_images (
  id            serial PRIMARY KEY,
  exercise_id   integer REFERENCES exercises(id) ON DELETE SET NULL, -- NULL = не привязана
  url           text NOT NULL,
  pathname      text NOT NULL,
  filename      text NOT NULL,
  content_type  text,
  size_bytes    integer,
  sort          integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX exercise_images_exercise_idx ON exercise_images(exercise_id);

CREATE TABLE style_presets (
  id               serial PRIMARY KEY,
  name             text NOT NULL,
  current_version  integer NOT NULL DEFAULT 1,
  archived         boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE style_preset_versions (
  id                 serial PRIMARY KEY,
  preset_id          integer NOT NULL REFERENCES style_presets(id) ON DELETE CASCADE,
  version            integer NOT NULL,
  name               text NOT NULL,
  video_template     text NOT NULL,
  keyframe_template  text NOT NULL,
  negative           text NOT NULL DEFAULT '',
  reps               text NOT NULL DEFAULT '1-2',
  ref_images         jsonb NOT NULL DEFAULT '[]',  -- [{url, role: 'trainer'|'gym'|'other', label}]
  default_params     jsonb NOT NULL DEFAULT '{}',  -- {aspectRatio, resolution, duration, audio, angles}
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (preset_id, version)
);

CREATE TABLE batches (
  id                      serial PRIMARY KEY,
  title                   text,
  preset_id               integer REFERENCES style_presets(id) ON DELETE SET NULL,
  preset_version          integer,
  refinement              text NOT NULL DEFAULT '',
  params                  jsonb NOT NULL DEFAULT '{}',
  model_ids               text[] NOT NULL DEFAULT '{}',
  angles                  text[] NOT NULL DEFAULT '{front}',
  auto_approve_keyframes  boolean NOT NULL DEFAULT false,
  status                  text NOT NULL DEFAULT 'active'
                          CHECK (status IN ('active', 'paused', 'canceled', 'done')),
  est_cost_usd            numeric(10,4) NOT NULL DEFAULT 0,
  created_at              timestamptz NOT NULL DEFAULT now(),
  finished_at             timestamptz
);

CREATE TABLE keyframes (
  id              serial PRIMARY KEY,
  exercise_id     integer NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  angle           text NOT NULL CHECK (angle IN ('front', 'side')),
  batch_id        integer REFERENCES batches(id) ON DELETE SET NULL,
  preset_id       integer REFERENCES style_presets(id) ON DELETE SET NULL,
  preset_version  integer,
  prompt          text NOT NULL DEFAULT '',
  image_model     text,
  source          text NOT NULL DEFAULT 'generated' CHECK (source IN ('generated', 'uploaded')),
  image_url       text,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'generating', 'review', 'approved', 'rejected', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  error           text,
  est_cost_usd    numeric(10,4) NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX keyframes_exercise_angle_idx ON keyframes(exercise_id, angle);
CREATE INDEX keyframes_created_idx ON keyframes(created_at);

CREATE TABLE jobs (
  id                serial PRIMARY KEY,
  batch_id          integer REFERENCES batches(id) ON DELETE SET NULL,
  exercise_id       integer NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  angle             text NOT NULL CHECK (angle IN ('front', 'side')),
  keyframe_id       integer REFERENCES keyframes(id) ON DELETE SET NULL,
  model_id          text NOT NULL,
  provider          text NOT NULL,
  mode              text NOT NULL CHECK (mode IN ('t2v', 'i2v', 'edit')),
  parent_job_id     integer REFERENCES jobs(id) ON DELETE SET NULL,
  preset_id         integer REFERENCES style_presets(id) ON DELETE SET NULL,
  preset_version    integer,
  final_prompt      text NOT NULL DEFAULT '',
  refinement        text NOT NULL DEFAULT '',
  keyframe_url      text,
  params            jsonb NOT NULL DEFAULT '{}',  -- фактически использованные: duration, aspectRatio, resolution, audio, seed
  has_audio         boolean NOT NULL DEFAULT false,
  provider_task_id  text,
  provider_meta     jsonb NOT NULL DEFAULT '{}',  -- например, interaction id для правок Omni
  status            text NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'keyframe', 'keyframe_review', 'submitted',
                                      'processing', 'done', 'failed', 'canceled')),
  attempts          integer NOT NULL DEFAULT 0,
  error             text,
  est_cost_usd      numeric(10,4) NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  submitted_at      timestamptz,
  finished_at       timestamptz,
  gen_time_ms       integer,
  video_url         text,
  review_status     text NOT NULL DEFAULT 'pending'
                    CHECK (review_status IN ('pending', 'approved', 'rejected')),
  rating            smallint CHECK (rating BETWEEN 1 AND 5),
  review_notes      text NOT NULL DEFAULT ''
);
CREATE INDEX jobs_exercise_idx ON jobs(exercise_id, angle);
CREATE INDEX jobs_batch_idx ON jobs(batch_id);
CREATE INDEX jobs_status_idx ON jobs(status);
CREATE INDEX jobs_created_idx ON jobs(created_at);
CREATE INDEX jobs_parent_idx ON jobs(parent_job_id);
-- Одобренным может быть только одно видео на пару «упражнение × ракурс»
CREATE UNIQUE INDEX jobs_one_approved_idx ON jobs(exercise_id, angle) WHERE review_status = 'approved';

CREATE TABLE settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
