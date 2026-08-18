CREATE TABLE IF NOT EXISTS credit_scores (
    id_number TEXT PRIMARY KEY,
    name      TEXT NOT NULL,
    score     INT  NOT NULL
);

INSERT INTO credit_scores (id_number, name, score) VALUES
    ('1001', 'Alice Chen',   720),
    ('1002', 'Bob Martinez', 580),
    ('1003', 'Carla Diaz',   700),
    ('1004', 'David Okafor', 810),
    ('1005', 'Priya Nair',   780)
ON CONFLICT (id_number) DO NOTHING;
