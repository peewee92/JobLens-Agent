"""Preparation uses the same durable single-attempt journal as extraction and match."""
from sqlalchemy import select
from app.application.job_requirements.call_models import RequirementCallConflict
from app.db.models import MatchReportORM, PreparationCallORM
from app.repositories.sqlalchemy_job_availability_guard import lock_job_write
from app.repositories.sqlalchemy_requirement_call import SqlAlchemyRequirementCalls, public_record
from app.repositories.sqlalchemy_semantic_call import assert_snapshot


def check_inputs(session, job_id, snapshot):
    assert_snapshot(session, job_id, snapshot)
    current = session.scalar(select(MatchReportORM.id).where(MatchReportORM.job_id == job_id)
        .order_by(MatchReportORM.created_at.desc(), MatchReportORM.id.desc()).limit(1))
    if current != snapshot["reportId"]:
        raise RequirementCallConflict("match_facts_changed")
    existing = session.scalar(select(PreparationCallORM.action_id).where(
        PreparationCallORM.job_id == job_id, PreparationCallORM.status == "completed",
        PreparationCallORM.snapshot["reportId"].as_string() == current))
    if existing:
        raise RequirementCallConflict("preparation_already_saved")


def record(row):
    return {**public_record(row, "result", "result"), "reportId": row.snapshot["reportId"],
            "createdAt": row.created_at.isoformat()}


class PreparationCalls(SqlAlchemyRequirementCalls):
    def __init__(self, factory):
        super().__init__(factory, record_type=PreparationCallORM,
                         snapshot_validator=check_inputs, serializer=record)

    def history(self, job_id):
        with self.sessions() as session:
            return [record(row) for row in session.scalars(select(PreparationCallORM).where(
                PreparationCallORM.job_id == job_id, PreparationCallORM.status == "completed"
            ).order_by(PreparationCallORM.created_at.desc()))]

    def complete(self, action_id, result):
        with self.sessions.begin() as session:
            lock_job_write(session)
            row = session.get(PreparationCallORM, action_id)
            if not row or row.status != "running" or row.attempts != 1:
                raise RequirementCallConflict("execution_superseded")
            check_inputs(session, row.job_id, row.snapshot)
            row.result, row.status = result, "completed"
