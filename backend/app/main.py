from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager

from app.core.config import settings
from app.db.relational import init_relational_db
from app.services import jobs as job_service
from app.api.routes import scenarios, jobs as jobs_routes, terrain
from app.api.routes import osm, assistant

"""
The legacy Mongo-backed half is imported defensively.

Making MONGODB_URL optional was not enough on its own: `motor` and the Beanie
document models are imported at module scope, so without those packages
installed the whole service failed to start — including the parts that have
nothing to do with Mongo. Configuration and installation are separate
questions, and neither should be able to take down the rest of the API.
"""
try:
    from app.api.routes import auth, projects
    from app.db.database import connect_to_mongo, close_mongo_connection, init_db
    LEGACY_AVAILABLE = True
except ImportError as exc:  # pragma: no cover - depends on what is installed
    print(f"[info] legacy document API unavailable ({exc.name} not installed)")
    LEGACY_AVAILABLE = False

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Handle startup and shutdown events"""
    # Startup
    print("[info] starting City Planning API")

    # Scenarios and jobs. Always available; needs no external service.
    init_relational_db()
    print("[info] relational store ready")

    # Legacy document store, only when configured. Previously a hard
    # requirement, which meant no Mongo instance meant no API at all.
    if LEGACY_AVAILABLE and settings.MONGODB_URL:
        await connect_to_mongo()
        await init_db()
        print("[info] document store ready")
    else:
        print("[info] legacy project endpoints disabled")

    yield

    # Shutdown
    print("[info] shutting down")
    job_service.shutdown(wait=False)
    if LEGACY_AVAILABLE and settings.MONGODB_URL:
        await close_mongo_connection()

app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    lifespan=lifespan
)

# CORS Configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000"],  # Vite default port
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include routers
if LEGACY_AVAILABLE:
    app.include_router(auth.router, prefix="/api/auth", tags=["Authentication"])
    app.include_router(projects.router, prefix="/api/v1/projects", tags=["Projects"])

app.include_router(scenarios.router, prefix="/api/v1/scenarios", tags=["Scenarios"])
app.include_router(terrain.router, prefix="/api/v1/scenarios", tags=["Terrain"])
app.include_router(osm.router, prefix="/api/v1/scenarios", tags=["OpenStreetMap"])
app.include_router(jobs_routes.router, prefix="/api/v1/jobs", tags=["Jobs"])
app.include_router(assistant.router, prefix="/api/v1/assistant", tags=["Assistant"])

@app.get("/")
async def root():
    return {
        "message": f"Welcome to {settings.APP_NAME} API",
        "version": settings.APP_VERSION,
        "docs": "/docs"
    }

@app.get("/health")
async def health_check():
    return {"status": "healthy"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        reload=settings.DEBUG
    )