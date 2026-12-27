
import express from "express";
import cors from "cors";
import { MongoClient, ObjectId } from "mongodb";
import "dotenv/config";
import { createRemoteJWKSet, jwtVerify } from "jose";

const PORT = Number(process.env.PORT) || 5000;

const app = express();

const allowedOrigins = [
  process.env.FRONTEND_URI,
  "http://localhost:3000",
  "http://127.0.0.1:3000",
].filter(Boolean);

app.use(cors({ origin: allowedOrigins }));
app.use(express.json());

// MongoDB Connection
const client = new MongoClient(process.env.MONGODB_URI);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (error) {
    console.error("MongoDB Connection Error:", error);
    throw error;
  }
}

const connectClient = await connectToMongoDB();

const db = connectClient.db("hermione");

const eventsCollection = db.collection("events");
const joinedEventsCollection = db.collection("joinedEvents");

// Better Auth JWT Verification
const JWKS = createRemoteJWKSet(
  new URL(`${process.env.FRONTEND_URI}/api/auth/jwks`)
);

// Verify Token Middleware
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).send({
      message: "Unauthorized access",
    });
  }

  const token = authHeader.split(" ")[1];

  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: process.env.FRONTEND_URI,
      audience: process.env.FRONTEND_URI,
    });

    if (!payload.email) {
      return res.status(401).send({
        message: "Invalid user token",
      });
    }

    req.user = payload;
    next();
  } catch (error) {
    return res.status(401).send({
      message: "Unauthorized access",
    });
  }
};

// Validate Future Event Date
const isFutureDate = (date) => {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return false;
  }

  const parsedDate = new Date(`${date}T00:00:00.000Z`);

  if (
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== date
  ) {
    return false;
  }

  const today = new Date().toISOString().slice(0, 10);

  return date > today;
};

// Validate Event Information
const validateEvent = (data) => {
  const requiredFields = [
    "title",
    "description",
    "eventType",
    "thumbnail",
    "location",
    "eventDate",
  ];

  for (const field of requiredFields) {
    if (
      typeof data[field] !== "string" ||
      !data[field].trim()
    ) {
      return `${field} is required`;
    }
  }

  if (data.title.trim().length < 5) {
    return "Event title must be at least 5 characters";
  }

  if (data.description.trim().length < 20) {
    return "Description must be at least 20 characters";
  }

  if (!isFutureDate(data.eventDate)) {
    return "Event date must be a future date";
  }

  return null;
};

// Create Event
app.post("/events", verifyToken, async (req, res) => {
  try {
    const eventData = {
      title: req.body.title?.trim(),
      description: req.body.description?.trim(),
      eventType: req.body.eventType?.trim(),
      thumbnail: req.body.thumbnail?.trim(),
      location: req.body.location?.trim(),
      eventDate: req.body.eventDate,
      userEmail: req.user.email,
      createdAt: new Date(),
    };

    const error = validateEvent(eventData);

    if (error) {
      return res.status(400).send({ message: error });
    }

    const result = await eventsCollection.insertOne(eventData);

    res.status(201).send({
      message: "Event created successfully",
      insertedId: result.insertedId,
    });
  } catch (error) {
    console.error("Create Event Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Get All Upcoming Events
app.get("/events", async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);

    const result = await eventsCollection
      .find({ eventDate: { $gt: today } })
      .sort({ eventDate: 1 })
      .toArray();

    res.send(result);
  } catch (error) {
    console.error("Get Events Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Get Upcoming Events
app.get("/events/upcoming", async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);

    const requestedLimit = Number(req.query.limit) || 6;
    const limit = Math.min(Math.max(requestedLimit, 1), 50);

    const result = await eventsCollection
      .find({ eventDate: { $gt: today } })
      .sort({ eventDate: 1 })
      .limit(limit)
      .toArray();

    res.send(result);
  } catch (error) {
    console.error("Upcoming Events Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Get My Events
app.get("/my-events", verifyToken, async (req, res) => {
  try {
    const result = await eventsCollection
      .find({ userEmail: req.user.email })
      .sort({ eventDate: 1 })
      .toArray();

    res.send(result);
  } catch (error) {
    console.error("My Events Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Get Single Event
app.get("/events/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid event ID" });
    }

    const result = await eventsCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!result) {
      return res.status(404).send({ message: "Event not found" });
    }

    res.send(result);
  } catch (error) {
    console.error("Get Single Event Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Update Event
app.put("/events/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid event ID" });
    }

    const existingEvent = await eventsCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!existingEvent) {
      return res.status(404).send({ message: "Event not found" });
    }

    if (existingEvent.userEmail !== req.user.email) {
      return res.status(403).send({
        message: "You cannot update another user's event",
      });
    }

    const updatedData = {
      title: req.body.title?.trim(),
      description: req.body.description?.trim(),
      eventType: req.body.eventType?.trim(),
      thumbnail: req.body.thumbnail?.trim(),
      location: req.body.location?.trim(),
      eventDate: req.body.eventDate,
    };

    const error = validateEvent(updatedData);

    if (error) {
      return res.status(400).send({ message: error });
    }

    const result = await eventsCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: updatedData }
    );

    await joinedEventsCollection.updateMany(
      { eventId: id },
      {
        $set: {
          title: updatedData.title,
          description: updatedData.description,
          eventType: updatedData.eventType,
          thumbnail: updatedData.thumbnail,
          location: updatedData.location,
          eventDate: updatedData.eventDate,
        },
      }
    );

    res.send({
      message: "Event updated successfully",
      result,
    });
  } catch (error) {
    console.error("Update Event Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Delete Event
app.delete("/events/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid event ID" });
    }

    const existingEvent = await eventsCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!existingEvent) {
      return res.status(404).send({ message: "Event not found" });
    }

    if (existingEvent.userEmail !== req.user.email) {
      return res.status(403).send({
        message: "You cannot delete another user's event",
      });
    }

    const result = await eventsCollection.deleteOne({
      _id: new ObjectId(id),
    });

    await joinedEventsCollection.deleteMany({ eventId: id });

    res.send({
      message: "Event deleted successfully",
      result,
    });
  } catch (error) {
    console.error("Delete Event Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Join Event
app.post("/joined-events", verifyToken, async (req, res) => {
  try {
    const { eventId } = req.body;

    if (!eventId || !ObjectId.isValid(eventId)) {
      return res.status(400).send({ message: "Invalid event ID" });
    }

    const event = await eventsCollection.findOne({
      _id: new ObjectId(eventId),
    });

    if (!event) {
      return res.status(404).send({ message: "Event not found" });
    }

    if (!isFutureDate(event.eventDate)) {
      return res.status(400).send({
        message: "This event is no longer available to join",
      });
    }

    const existingJoin = await joinedEventsCollection.findOne({
      eventId: eventId,
      userEmail: req.user.email,
    });

    if (existingJoin) {
      return res.status(409).send({
        message: "You have already joined this event",
      });
    }

    const joinedData = {
      eventId: eventId,
      title: event.title,
      description: event.description,
      eventType: event.eventType,
      thumbnail: event.thumbnail,
      location: event.location,
      eventDate: event.eventDate,
      userEmail: req.user.email,
      joinedAt: new Date(),
    };

    const result = await joinedEventsCollection.insertOne(joinedData);

    res.status(201).send({
      message: "You joined this event successfully",
      insertedId: result.insertedId,
    });
  } catch (error) {
    console.error("Join Event Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Get Joined Events
app.get("/joined-events", verifyToken, async (req, res) => {
  try {
    const result = await joinedEventsCollection
      .find({ userEmail: req.user.email })
      .sort({ eventDate: 1 })
      .toArray();

    res.send(result);
  } catch (error) {
    console.error("Get Joined Events Error:", error);
    res.status(500).send({ message: "Internal server error" });
  }
});

// Root Route
app.get("/", (req, res) => {
  res.send("Hermione server is running");
});

// Start Server
if (process.env.NODE_ENV !== "production") {
  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

export default app;
