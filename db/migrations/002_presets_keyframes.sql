-- Stage 2: keyframe params + default style preset

ALTER TABLE keyframes ADD COLUMN aspect_ratio text NOT NULL DEFAULT '9:16';
ALTER TABLE keyframes ADD COLUMN params jsonb NOT NULL DEFAULT '{}';   -- imageSize, refs, warnings, refinement
ALTER TABLE keyframes ADD COLUMN started_at timestamptz;
ALTER TABLE keyframes ADD COLUMN gen_time_ms integer;
-- One approved keyframe per exercise × angle × aspect ratio
CREATE UNIQUE INDEX keyframes_one_approved_idx ON keyframes(exercise_id, angle, aspect_ratio) WHERE status = 'approved';

WITH p AS (
  INSERT INTO style_presets (name, current_version) VALUES ('Studio trainer (default)', 1) RETURNING id
)
INSERT INTO style_preset_versions (preset_id, version, name, video_template, keyframe_template, negative, reps, ref_images, default_params)
SELECT p.id, 1, 'Studio trainer (default)',
$tpl$Create a {{duration}}-second instructional fitness video of the exercise "{{name}}".

Exercise: {{description}}
Target muscles: {{muscle_groups}}.

Movement — follow these instructions exactly:
{{instructions}}

Mandatory technique constraints (must be clearly respected in every repetition):
{{safety_notes}}

Scene and style:
- The same athletic trainer as in the starting frame, wearing plain solid-color sportswear without logos.
- Neutral light seamless studio background, soft even lighting, no harsh shadows.
- Use only the equipment described in the exercise (for example a bench, barbell, dumbbells or a mat), placed realistically.
- Camera: {{angle}}, locked off at chest height, the athlete's full body always in frame. No camera movement, cuts or zoom.

Motion:
- Perform {{reps}} slow, controlled repetitions with correct biomechanics and the full range of motion described above.
- Start and end in exactly the same position and pose so the clip loops seamlessly.
- Natural, realistic human motion with a steady tempo and no extra movements.

No text, captions, logos, watermarks, music or voice-over.$tpl$,
$tpl$Photorealistic still photo: the starting position of the exercise "{{name}}", {{angle}}.

Exercise: {{description}}
The movement (show only its very first moment, the starting position):
{{instructions}}

The posture must already respect these technique constraints:
{{safety_notes}}

- The same athletic trainer as in the trainer reference image (same face, build and outfit), plain solid-color sportswear without logos.
- Environment as in the studio reference image: neutral light seamless background, soft even lighting.
- Equipment exactly as described in the exercise; match the exercise reference images for equipment and starting posture, but not for the person's identity.
- Camera at chest height, the whole body in frame with some margin around it, sharp focus, no motion blur.
- No text, logos or watermarks.$tpl$,
'text, captions, subtitles, logos, watermarks, music, camera movement, cuts, zoom, extra people, distorted anatomy, extra limbs or fingers, unnatural joint angles, jerky or fast motion',
'1-2',
'[]'::jsonb,
'{"aspectRatio": "9:16", "resolution": "720p", "duration": 5, "audio": false, "angles": ["front"]}'::jsonb
FROM p;

INSERT INTO settings (key, value)
SELECT 'default_preset_id', to_jsonb(id) FROM style_presets ORDER BY id LIMIT 1;
