const mongoose = require('mongoose');
const dotenv = require('dotenv');
const dns = require('dns')

dotenv.config();

//  system to force use google dn for connection establishmnet
dns.setServers(["8.8.8.8", "8.8.4.4"]);

// MongoDB connecton establishment
const connectDB = async()=>{
    try{
        await mongoose.connect(process.env.MONGO_URI, {
            maxPoolSize: 20,
            minPoolSize: 5,
            serverSelectionTimeoutMS: 5000,
            socketTimeoutMS: 45000,
        }); // MongoDB connection string from env file
        console.log('MongoDB Connected Sucessfully');

        if (process.env.ENABLE_MONGO_PROFILER !== 'false') {
            const slowms = Number(process.env.MONGO_SLOW_MS) || 100;
            try {
                await mongoose.connection.db.command({ profile: 1, slowms });
                console.log(`MongoDB Slow-Query Profiler enabled (slowms: ${slowms})`);
            } catch (profErr) {
                console.warn('MongoDB Slow-Query Profiler skipped:', profErr.message);
            }
        }
    } catch (error){
        console.error('MongoDb Connection Failed :', error.message || error);
        process.exit(1);
    }
};

module.exports = connectDB