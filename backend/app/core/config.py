import secrets
import warnings
from pathlib import Path
from typing import Optional

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Application settings loaded from environment variables"""

    # ------------------------------------------------------------------
    # Legacy document store.
    #
    # Optional so the service can start without it. The Mongo-backed project
    # endpoints predate the relational store below and are not used by the
    # viewer; leaving the setting required meant the app could not boot at all
    # without a Mongo instance, including for work that never touches it.
    # ------------------------------------------------------------------
    MONGODB_URL: Optional[str] = None
    DATABASE_NAME: str = "city_planning"

    # ------------------------------------------------------------------
    # Relational store: scenarios and jobs.
    #
    # SQLite by default so a developer needs no infrastructure at all. Point
    # DATABASE_URL at Postgres in any shared deployment — nothing here depends
    # on SQLite, and the spatial work to come needs PostGIS.
    #
    # These tables are deliberately *not* spatial: a scenario is metadata and a
    # job is a status row. Geometry and rasters live elsewhere (DATA_DIR),
    # which is why the relational store can be this boring.
    # ------------------------------------------------------------------
    DATABASE_URL: str = "sqlite:///./data/city.db"

    # ------------------------------------------------------------------
    # Where derived data lands.
    #
    # Rasters go to the filesystem rather than into the database. The plan
    # originally called for raster2pgsql; on reflection that is the wrong
    # default — a heightfield is a large binary blob that is always read whole
    # and never queried by value, so it is far cheaper served straight from
    # disk or object storage. PostGIS earns its place for *vector* work
    # (parcels, networks, intersections), which is the next phase.
    # ------------------------------------------------------------------
    DATA_DIR: Path = Path("./data")

    # ------------------------------------------------------------------
    # Elevation source.
    #
    # AWS "terrarium" terrain tiles: global, public, no API key, PNG-encoded
    # heights derived mainly from SRTM and NED. Chosen over OpenTopography
    # precisely because it needs no credential, so ingest works out of the box.
    # ------------------------------------------------------------------
    TERRAIN_TILE_URL: str = (
        "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
    )
    # Zoom 13 is ~18 m per pixel at mid latitudes, close to the ~30 m native
    # resolution of the underlying data. Higher zooms only interpolate.
    TERRAIN_ZOOM: int = 13
    TERRAIN_HTTP_TIMEOUT: float = 30.0

    # OpenStreetMap, via Overpass. A public instance with no key, so it is
    # rate limited per address — hence the generous timeout and the job
    # wrapper rather than a request-time fetch.
    OVERPASS_URL: str = "https://overpass-api.de/api/interpreter"
    OVERPASS_TIMEOUT: float = 90.0
    # Overpass asks that clients identify themselves and turns away some that
    # do not. It is a volunteer-run shared service.
    OVERPASS_USER_AGENT: str = "3dcity-planner/0.1 (city planning viewer)"

    # ------------------------------------------------------------------
    # Planning assistant (Claude).
    #
    # The key stays here, server-side; the browser never sees it. Optional:
    # without it the assistant reports itself as not set up and nothing else
    # is affected. The SDK will also find ANTHROPIC_API_KEY in the process
    # environment or an `ant auth login` profile.
    # ------------------------------------------------------------------
    ANTHROPIC_API_KEY: Optional[str] = None
    ASSISTANT_MODEL: str = "claude-opus-5-5"
    # Multi-step tool use: medium is where this model is tuned to start.
    ASSISTANT_EFFORT: str = "medium"
    # The service listens on every interface (run.py binds 0.0.0.0), so by
    # default the assistant answers only requests from this machine - anyone
    # else on the network could otherwise spend the key.
    ASSISTANT_ALLOW_REMOTE: bool = False

    # JWT
    SECRET_KEY: Optional[str] = None
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30

    # App
    APP_NAME: str = "City Planning Platform"
    APP_VERSION: str = "1.0.0"
    DEBUG: bool = False

    class Config:
        env_file = ".env"
        case_sensitive = True

    def model_post_init(self, __context) -> None:
        """
        Generate a throwaway signing key when none is configured.

        Deliberately *not* a constant checked into the repository: a default
        secret in source is a real vulnerability the moment someone deploys
        without setting it. A per-process random key means tokens do not
        survive a restart, which is harmless in development and impossible to
        mistake for production-ready.
        """
        if not self.SECRET_KEY:
            object.__setattr__(self, "SECRET_KEY", secrets.token_urlsafe(32))
            warnings.warn(
                "SECRET_KEY is not set; using a random key for this process. "
                "Issued tokens will not survive a restart. Set SECRET_KEY in "
                "the environment for any real deployment.",
                RuntimeWarning,
                stacklevel=2,
            )


settings = Settings()
