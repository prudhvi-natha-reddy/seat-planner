import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/** Which staff member may scan tickets at which event. Assigned by the event's organizer. */
const eventStaffSchema = new mongoose.Schema(
  {
    eventId: { type: ObjectId, ref: "Event", required: true },
    staffId: { type: ObjectId, ref: "User", required: true },
    assignedBy: { type: ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);
// One assignment per person per event; a second "add" is a 409, not a duplicate row.
eventStaffSchema.index({ eventId: 1, staffId: 1 }, { unique: true, name: "uniq_staff_per_event" });
// "My assignments" for a staff member.
eventStaffSchema.index({ staffId: 1, createdAt: -1 });

export const EventStaff = mongoose.model("EventStaff", eventStaffSchema);
