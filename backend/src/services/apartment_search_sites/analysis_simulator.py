"""Development processing only. This callable never writes task state."""

import asyncio
import json
import logging

from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME
from src.schemas.apartment_search_sites import AnalysisHandoff, AnalysisOutcome, SimulatedListing, TaskResults

logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)


async def simulate_analysis(handoff: AnalysisHandoff, *, delay_seconds: float = 3.0,
                            fail: bool = False) -> AnalysisOutcome:
    await asyncio.sleep(delay_seconds)
    if handoff.input_snapshot is None:
        return AnalysisOutcome(kind="fail", failure_code="receipt_input_not_uploaded")
    logger.info(json.dumps({"event": "apartment.simulator_outcome", "task_id": str(handoff.task_id),
                            "user_id": str(handoff.user_id), "analysis_token": str(handoff.analysis_token),
                            "outcome": "fail" if fail else "complete"}))
    if fail:
        return AnalysisOutcome(kind="fail", failure_code="simulated_analysis_failure")
    return AnalysisOutcome(kind="complete", results=TaskResults(
        listings=tuple(SimulatedListing(listing_id=f"simulated-{index}", source=site,
                                       title=f"Simulated apartment {index}", rank=index)
                       for index, site in enumerate(handoff.input_snapshot.target_sites, 1)),
        market_summary="SIMULATED development results. No listing search, analysis, or ranking was performed.",
    ))
