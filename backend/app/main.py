from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from contextlib import asynccontextmanager

from app.core.config import settings
from app.db.relational import init_relational_db
from app.core.guard import RequestGuard
from app.services import assistant as assistant_service, jobs as job_service
from app.api.routes import scenarios, jobs as jobs_routes, terrain
from app.api.routes import osm, assistant

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Handle startup and shutdown events"""
    # Startup
    print("[info] starting City Planning API")

    # Scenarios and jobs. Needs no external service.
    init_relational_db()
    job_service.fail_interrupted()
    print("[info] relational store ready")

    yield

    # Shutdown
    print("[info] shutting down")
    job_service.shutdown(wait=False)
    await assistant_service.close()

app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    lifespan=lifespan
)

# CORS Configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    # No cookies or sign-in here, so nothing to send along.
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)
app.add_middleware(RequestGuard, origins=settings.CORS_ORIGINS)

# A page on another site can point its own host name at this machine and then
# call the API as if it were local. Its requests still carry that name.
app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.ALLOWED_HOSTS)

# Include routers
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
        host="127.0.0.1",
        port=8000,
        reload=settings.DEBUG
    )