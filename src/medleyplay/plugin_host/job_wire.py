"""The messages between the server and a Job process: one JSON object per line.

```text
server -> job  {"type": "job", "package": "medleyplay.plugins", "plugins": ["parrot"],
                "program": "tests.support.programs:ECHO", "request": {"text": "hi"},
                "work_dir": "/data/jobs/7"}
job -> server  {"type": "progress", "fraction": 0.5, "message": "Halfway", "peak_memory": 1}
job -> server  {"type": "finished", "outcomes": [], "peak_memory": 1}
```

A finished Job's result is in `result.json` in its working folder, so a large
result never has to fit in one message.
"""

from typing import Annotated, Final, Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue, TypeAdapter

from medleyplay.download_receipts import DownloadStage
from medleyplay.plugin_api import AiEndpoint, DownloadBackend, PartNumber, VideoId

RESULT_FILE: Final = "result.json"
LOCK_FILE: Final = "lock"
"""The file in the working folder whose lock is held while the Job's process runs."""

type JobFailureKind = Literal[
    "network",
    "auth",
    "plugin",
    "program",
    "gone",
    "refused",
    "invalid",
    "invalid_artifact",
    "provider_refused",
    "response_unknown",
    "backend_unavailable",
]
"""Why a Job failed: the site's network, its login, a plugin, or the Job's own program.

A program may also fail its Job because the site no longer has what it asked for
(`gone`), because the site refused the request (`refused`), or because the site
answered with something unusable (`invalid`).
"""


class _Message(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


class SelectedDownloader(_Message):
    """Bind the Source Downloader's declaration to the plugin that owns it."""

    owner: str
    backend: DownloadBackend


class JobStart(_Message):
    """Load `plugins` from `package`, then run `program` on `request` in `work_dir`."""

    type: Literal["job"] = "job"
    package: str
    plugins: tuple[str, ...]
    program: str
    request: JsonValue
    work_dir: str
    login: str | None = None
    """The path of a copy of a login in the working folder, for the program to pass on."""
    proxy: str | None = Field(default=None, repr=False)
    """The household's proxy for the Job's site, for the program to pass on; never on disk."""
    ai: tuple[AiEndpoint, ...] = Field(default=(), repr=False)
    """The AI providers the Job is lent, in order, keys included, for the program to pass on;
    never on disk."""
    tavily_key: str | None = Field(default=None, repr=False)
    held_videos: tuple[VideoId, ...] = ()
    downloader: SelectedDownloader | None = None


class KeyOutcome(_Message):
    """How one plugin key's calls in a Job went, for the plugin's circuit breaker.

    `trailing_failures` counts the faults in a row at the end of the Job;
    `succeeded` says whether any call before them succeeded.
    """

    plugin: str
    key: str
    trailing_failures: int
    succeeded: bool
    last_failure: str = ""


class JobProgress(_Message):
    """How far the Job has got, and the process's peak memory in bytes."""

    type: Literal["progress"] = "progress"
    fraction: float | None = None
    message: str = ""
    peak_memory: int


class DownloadProgress(_Message):
    """A download progress frame with no free text."""

    type: Literal["download_progress"] = "download_progress"
    fraction: Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)] | None = None
    stage: DownloadStage
    part: PartNumber | None = None
    current: PartNumber | None = None
    total: PartNumber | None = None
    peak_memory: int


class JobFinished(_Message):
    """The program finished; its result is in the working folder."""

    type: Literal["finished"] = "finished"
    outcomes: tuple[KeyOutcome, ...] = ()
    peak_memory: int


class JobFailed(_Message):
    """The program failed; `plugin` and `key` name the provider at fault, when known."""

    type: Literal["failed"] = "failed"
    kind: JobFailureKind
    message: str
    plugin: str | None = None
    key: str | None = None
    outcomes: tuple[KeyOutcome, ...] = ()
    peak_memory: int
    provider_video: VideoId | None = None
    provider_part: PartNumber | None = None
    http_status: Annotated[int, Field(ge=100, le=599)] | None = None


type FromJob = Annotated[
    JobProgress | DownloadProgress | JobFinished | JobFailed, Field(discriminator="type")
]

FROM_JOB: Final = TypeAdapter[FromJob](FromJob)
