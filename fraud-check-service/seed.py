import os

import redis

r = redis.Redis(
    host=os.environ.get("REDIS_HOST", "localhost"),
    port=int(os.environ.get("REDIS_PORT", "6379")),
    decode_responses=True,
)

DATA = {
    "1001": "low",
    "1002": "low",
    "1003": "high",
    "1004": "low",
    "1005": "medium",
}

for id_number, risk in DATA.items():
    r.set(f"fraud:{id_number}", risk)

print(f"seeded {len(DATA)} fraud records")
