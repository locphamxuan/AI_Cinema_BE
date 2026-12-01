-- This is an empty migration.-- T16 is no longer an age rating (2026-12-01): those films become "Không giới hạn".
UPDATE movies SET age_rating = NULL WHERE age_rating = 'T16';