import os

import redis
from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()

r = redis.Redis(
    host=os.environ.get("REDIS_HOST", "localhost"),
    port=int(os.environ.get("REDIS_PORT", "6379")),
    decode_responses=True,
)


@app.get("/health")
def health():
    return {"status": "ok"}


# This is the "fragile" side of the demo: application-service calls this
# endpoint with a plain fetch, no timeout, no retry. The interesting chaos
# target is the TCP connection this handler makes to Redis.
@app.get("/fraud/{id_number}")
def fraud(id_number: str):
    risk = r.get(f"fraud:{id_number}")
    if risk is None:
        return JSONResponse(status_code=404, content={"error": "id_number not found"})
    return {"id_number": id_number, "risk": risk}
