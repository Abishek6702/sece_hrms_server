const mongoose = require('mongoose');
const dotenv = require('dotenv');
const dns = require('dns')

dotenv.config();

//  system to force use google dn for connection establishmnet
dns.setServers(["8.8.8.8", "8.8.4.4"]);

const attachSlowQueryLogger = (slowms) => {
    const queryOps = [
        'find',
        'findOne',
        'findOneAndUpdate',
        'countDocuments',
        'distinct',
        'updateOne',
        'updateMany',
    ];
    mongoose.plugin((schema) => {
        for (const op of queryOps) {
            schema.pre(op, function () {
                this._queryStart = Date.now();
            });
            schema.post(op, function () {
                if (!this._queryStart) return;
                const ms = Date.now() - this._queryStart;
                if (ms > slowms) {
                    const modelName = this.model?.modelName || 'Query';
                    console.warn(`[SLOW QUERY] ${modelName}.${op} - ${ms}ms`);
                }
            });
        }
        schema.pre('aggregate', function () {
            this._queryStart = Date.now();
        });
        schema.post('aggregate', function () {
            if (!this._queryStart) return;
            const ms = Date.now() - this._queryStart;
            if (ms > slowms) {
                const modelName = this._model?.modelName || 'Aggregate';
                console.warn(`[SLOW QUERY] ${modelName}.aggregate - ${ms}ms`);
            }
        });
    });
};

// MongoDB connecton establishment
const connectDB = async()=>{
    try{
        const profilerEnabled = process.env.ENABLE_MONGO_PROFILER !== 'false';
        const slowms = Number(process.env.MONGO_SLOW_MS) || 100;
        if (profilerEnabled) {
            attachSlowQueryLogger(slowms);
        }

        await mongoose.connect(process.env.MONGO_URI, {
            maxPoolSize: 20,
            minPoolSize: 5,
            serverSelectionTimeoutMS: 5000,
            socketTimeoutMS: 45000,
        }); // MongoDB connection string from env file
        console.log('MongoDB Connected Sucessfully');

        if (profilerEnabled) {
            try {
                await mongoose.connection.db.command({ profile: 1, slowms });
                console.log(`MongoDB Slow-Query Profiler enabled (slowms: ${slowms})`);
            } catch {
                console.log(`MongoDB Slow-Query Console Logger active (slowms: ${slowms})`);
            }
        }
    } catch (error){
        console.error('MongoDb Connection Failed :', error.message || error);
        process.exit(1);
    }
};

module.exports = connectDB